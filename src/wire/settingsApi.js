/**
 * 设置页与客户端 API：设置读写、会话开关、记忆图谱、用户模型。
 * 可移植设置写仓库的 <dataDir>/config.json；dataDir / deviceId / journal.remote 只写本机。
 * 写完 reload 把 cfg 就地更新，下一轮生效；onSaved 负责把仓库配置的改动提交进 git。
 * dataDir / deviceId / prompt.order / journal.git 启动时已经定下，UI 上标「需重启」。
 */
import { basename } from 'node:path'

import { DEFAULT_CONFIG, loadConfig, resolveDataDir, splitConfig } from '../config.js'
import { repoConfigPath } from '../layout.js'
import { observationStats } from '../observations.js'
import { personaName } from '../call.js'
import { buildUserModel } from '../userModel.js'
import { memoryStats } from '../memory.js'
import { band, baseline, decay, moodSummary } from '../mood.js'
import { buildGraph } from '../graph.js'
import { buildHealth } from '../health.js'
import { buildMemoryView } from '../memoryView.js'
import { normalizeRename } from '../replay.js'
import { AXES } from '../traits.js'
import { buildPromptPreview } from './prompt.js'
import { readBackgroundModelState, saveBackgroundModelChoice } from './backgroundModel.js'
import {
  installBackgroundModelApi, installGraphApi, installMemoryApi, installSessionApi, installSettingsApi, installTraitsApi,
  installUserModelApi, mergeIntoFile,
} from '../settings.js'

/**
 * @param {{ ctx: any, cfg: object, inlineConfig: object, getCurrent: () => any, deviceId: string,
 *   dataDir: string, sessionGate: any, findAgent: (id?: string) => any,
 *   refresh: () => any, record: (event: object) => any, log: any }} deps
 */
export function registerSettingsApis({
  ctx, cfg, inlineConfig, getCurrent, deviceId, dataDir, sessionGate, findAgent, refresh, record, log, onSaved, reviewUserModel,
  projectId, organizeMemory, usage,
}) {
  function reloadConfig() {
    Object.assign(cfg, loadConfig(inlineConfig))
    // 半衰期变了不能等下一轮对话：立刻让 state core 按新配置重放，设置页返回的 status 才是新的。
    try {
      refresh?.()
    } catch (error) {
      log.warn?.(`[personality] 配置重载后刷新状态失败：${error.message}`)
    }
    log.info?.(`[personality] 配置已重载：${cfg.configFile}`)
  }

  /**
   * 拆分保存：只有本机键写 localConfigFile，其余进仓库 config.json。
   * 同一笔 patch 里改了 dataDir 时，可移植键写进「新目录」的 config.json（重启后就读它）。
   */
  function saveSettings(patch) {
    const { portable, local } = splitConfig(patch)
    const hasDataDir = Object.prototype.hasOwnProperty.call(patch, 'dataDir')
    const written = []
    if (Object.keys(local).length) {
      if (!cfg.localConfigFile) throw new Error('没有可写的本机配置文件')
      mergeIntoFile(cfg.localConfigFile, local)
      written.push(cfg.localConfigFile)
    }
    if (hasDataDir || Object.keys(portable).length) {
      const repoFile = hasDataDir
        ? repoConfigPath(resolveDataDir(patch.dataDir))
        : cfg.configFile
      mergeIntoFile(repoFile, portable)
      written.push(repoFile)
    }
    return written
  }

  installSettingsApi(ctx, {
    usage,
    file: () => cfg.configFile,
    save: saveSettings,
    onSaved: typeof onSaved === 'function' ? onSaved : undefined,
    getConfig: () => cfg,
    getDefaults: () => DEFAULT_CONFIG,
    reload: reloadConfig,
    preview: () => buildPromptPreview({
      cfg,
      state: (typeof refresh === 'function' ? refresh() : getCurrent()).state,
    }),
    rename: (value) => {
      const name = normalizeRename(value)
      if (!name) return { error: '名字须为 1–32 个字符，不能包含控制字符或换行。' }
      const { state } = refresh()
      if (state.phase !== 'active') return { error: '格·记忆还没出生，不能改名。' }
      if (state.profile.name !== name) record({ kind: 'rename', name })
      return { name, events: getCurrent().state.stats?.events ?? 0 }
    },
    status: () => {
      const { state } = getCurrent()
      const stats = memoryStats(state)
      const now = Date.now()
      const moodNow = decay(
        state.mood ?? {},
        baseline(state.traits ?? {}),
        now,
        Number(cfg.mood?.halfLifeHours ?? 6),
      )
      return {
        phase: state.phase,
        name: personaName(state, cfg.name) || null,
        turns: state.stats?.userTurns ?? 0,
        events: state.stats?.events ?? 0,
        deviceId,
        dataDir,
        memories: memoryStats(state, 'self').visible,
        userMemories: memoryStats(state, 'user').visible,
        observations: observationStats(state).count,
        folded: stats.folded,
        episodes: Object.keys(state.episodes ?? {}).length,
        mood: {
          v: moodNow.v,
          e: moodNow.e,
          t: moodNow.t,
          label: band(moodNow).label,
          summary: moodSummary(moodNow),
        },
        traits: Object.fromEntries(AXES.map((axis) => {
          const slot = state.traits?.[axis] ?? {}
          return [axis, {
            v: Number.isFinite(slot.v) ? slot.v : 0.5,
            n: Number(slot.n) || 0,
            pinned: Boolean(slot.pinned),
          }]
        })),
        health: buildHealth(state, now, { memory: cfg.memory }),
        enabled: cfg.enabled,
      }
    },
    overridden: () => Object.keys(inlineConfig ?? {}),
    log,
  })

  installSessionApi(ctx, {
    gate: sessionGate,
    resolveAgent: findAgent,
    globalEnabled: () => cfg.proactive?.enabled !== false,
    log,
  })

  installGraphApi(ctx, {
    getGraph: () => buildGraph(refresh().state, Date.now(), { memory: cfg.memory }),
    log,
  })

  installUserModelApi(ctx, {
    getModel: () => buildUserModel(refresh().state),
    dropObservation: (key) => record({ kind: 'observation-drop', key }),
    clearObservations: () => record({ kind: 'observation-clear' }),
    forgetPage: (path) => record({ kind: 'forget', path, why: '用户模型里删除' }),
    review: typeof reviewUserModel === 'function' ? () => reviewUserModel() : undefined,
    log,
  })

  installTraitsApi(ctx, {
    pin: (axis, pinned) => record({ kind: 'pin', axis, pinned }),
    log,
  })

  installBackgroundModelApi(ctx, {
    read: () => readBackgroundModelState(ctx),
    save: async (body) => {
      await saveBackgroundModelChoice(ctx, body)
      return readBackgroundModelState(ctx)
    },
    log,
  })

  /** 宿主的 workspaceRegistry 里记着工作区标题和路径；projectId 能把路径对回工作区 id */
  function workspaceLabels() {
    const labels = {}
    const list = ctx?.get?.('workspaceRegistry')?.list?.() ?? []
    for (const workspace of Array.isArray(list) ? list : []) {
      const path = workspace?.path
      if (typeof path !== 'string' || !path) continue
      try {
        const id = projectId?.(path)
        if (!id) continue
        const label = workspace?.title || workspace?.name || basename(path)
        if (label) labels[id] = String(label)
      } catch {
        /* 单个工作区算不出 id 不影响其他项 */
      }
    }
    return labels
  }

  installMemoryApi(ctx, {
    getView: () => buildMemoryView(refresh().state, Date.now(), { memory: cfg.memory, labels: workspaceLabels() }),
    organize: typeof organizeMemory === 'function' ? (target) => organizeMemory(target) : undefined,
    setIndex: (target, paths, manual) => record({
      kind: 'index-set',
      scope: target.scope,
      ...(target.workspace ? { workspace: target.workspace } : {}),
      paths,
      ...(manual ? { manual: true } : {}),
    }),
    forgetScope: (target) => record({
      kind: 'forget-scope',
      scope: target.scope,
      workspace: target.workspace,
      why: '设置页删除工作区',
    }),
    log,
  })
}
