/**
 * 设置页与客户端 API：设置读写、会话开关、记忆图谱、用户模型。
 * 客户端读写的就是 $DSH_HOME/personality.json；写完 reload 把 cfg 就地更新，下一轮生效。
 * dataDir / deviceId / prompt.order / journal.git 启动时已经定下，UI 上标「需重启」。
 */
import { DEFAULT_CONFIG, loadConfig } from '../config.js'
import { observationStats } from '../observations.js'
import { buildUserModel } from '../userModel.js'
import { memoryStats } from '../memory.js'
import { band, baseline, decay, moodSummary } from '../mood.js'
import { buildGraph } from '../graph.js'
import { buildHealth } from '../health.js'
import { normalizeRename } from '../replay.js'
import { installGraphApi, installSessionApi, installSettingsApi, installUserModelApi } from '../settings.js'

/**
 * @param {{ ctx: any, cfg: object, inlineConfig: object, getCurrent: () => any, deviceId: string,
 *   dataDir: string, sessionGate: any, findAgent: (id?: string) => any,
 *   refresh: () => any, record: (event: object) => any, log: any }} deps
 */
export function registerSettingsApis({
  ctx, cfg, inlineConfig, getCurrent, deviceId, dataDir, sessionGate, findAgent, refresh, record, log,
}) {
  function reloadConfig() {
    Object.assign(cfg, loadConfig(inlineConfig))
    log.info?.(`[personality] 配置已重载：${cfg.configFile}`)
  }

  installSettingsApi(ctx, {
    file: cfg.configFile,
    getConfig: () => cfg,
    getDefaults: () => DEFAULT_CONFIG,
    reload: reloadConfig,
    rename: (value) => {
      const name = normalizeRename(value)
      if (!name) return { error: '名字须为 1–32 个字符，不能包含控制字符或换行。' }
      const { state } = refresh()
      if (state.phase !== 'active') return { error: '人格尚未出生，不能改名。' }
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
        name: state.profile.name,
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
    log,
  })
}
