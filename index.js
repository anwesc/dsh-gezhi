/**
 * dsh-gezhi（格·记忆）—— 从名字开始，慢慢长成自己。
 *
 * 一句话：**事件是唯一真源，性格是慢变量，心情是快变量，语气是它们的投影。**
 *
 *   对话 ──appraise──▶ affect 事件 ──replay──▶ state ──prompt──▶ 这一轮怎么说话
 *                          │                    │
 *                          │                    └── PERSONA.md（人看；旧名 PROFILE.md）
 *                          └── journal/<device>/YYYY-MM.jsonl（git 同步）
 *
 * 设计红线（改代码前先读一遍）：
 * 1. 不写 state 到真源：所有写操作都是 append 事件，state/state.json 只是缓存。
 * 2. 不交互 git：失败只记日志 + 退避，绝不阻塞一轮对话。
 * 3. 心情不碰性格：appraise 只产出 affect；成长必须有 evidence，且限速。
 * 4. 语气不碰事实：prompt 里明确"不确定就说不确定"优先于任何心情档位。
 */
import { join } from 'node:path'

import { loadStartupConfig } from './src/config.js'
import { mergeIntoFile, readConfigFile } from './src/settings.js'
import { defineTool as localDefineTool } from './src/define-tool.js'
import { createRecallContexts } from './src/recallContext.js'
import { createEmbedder } from './src/embed.js'
import { WORKLOG, createWorklogBuffer } from './src/worklog.js'
import { EPISODE, createEpisodeBuffer } from './src/episode.js'
import { registerAgentHooks } from './src/wire/agentHooks.js'
import { registerConversation } from './src/wire/conversation.js'
import { createBondSettler } from './src/wire/bondGrowth.js'
import { createUserReview } from './src/wire/userReview.js'
import { createGrowthReview } from './src/wire/growthReview.js'
import { registerCommands } from './src/wire/commands.js'
import { registerSettingsApis } from './src/wire/settingsApi.js'
import { createConsolidation } from './src/wire/consolidate.js'
import { createUsageLedger } from './src/wire/usageLedger.js'
import { createPersistence, createVectorSync } from './src/wire/persist.js'
import { createSessionIndex } from './src/wire/sessionIndex.js'
import { registerPromptContexts } from './src/wire/prompt.js'
import { createMemoryHooks } from './src/wire/memory.js'
import { createStateCore } from './src/wire/state.js'
import { registerToolsWire } from './src/wire/toolsWire.js'
import { createProjectId, findAgentIn, pickLogger, sessionCwd } from './src/wire/host.js'
import { bootstrapData } from './src/wire/bootstrap.js'
import { registerRepoSkills } from './src/skills.js'
import { SessionGate } from './src/sessions.js'
import { bindBackgroundModelSlot } from './src/wire/modelSlot.js'

export const name = 'persona'
export const inject = ['tools', 'systemPrompt', 'agents']

/**
 * 测试接缝：DSH 宿主里 defineTool 由 @deepseek-ai/dsh-tools 提供，
 * 但单测里没有这个包。允许测试注入一个等价实现，生产路径不受影响。
 */
let defineToolOverride = null
export function __setDefineTool(fn) {
  defineToolOverride = fn
}

/**
 * 宿主的 defineTool：能用就用（schema 编译与参数校验更完整），
 * 解析不到就用本地等价实现。**不能**因为解析失败就跳过工具注册。
 */
let hostDefineTool = null
try {
  ;({ defineTool: hostDefineTool } = await import('@deepseek-ai/dsh-tools'))
} catch {
  hostDefineTool = null
}

export function apply(ctx, inlineConfig = {}) {
  const log = pickLogger(ctx)
  const startup = loadStartupConfig(inlineConfig)
  const cfg = startup.cfg
  if (cfg.enabled === false) {
    log.info?.('[personality] enabled=false，跳过')
    return
  }
  if (startup.migrated) log.info?.(`[personality] 旧默认存储仓库已迁到 ${startup.migrated}`)
  else if (startup.error) log.warn?.(`[personality] 旧默认存储仓库迁移失败（继续使用旧目录）：${startup.error.message}`)

  /** 数据目录 / 设备 id / journal 仓库（见 src/wire/bootstrap.js） */
  const { dataDir, paths, deviceId, gitReady } = bootstrapData(cfg, log)
  /** 工作区 id：优先 git remote（跨机器同一个仓库算一个），没有远端退回本机路径+设备 */
  const projectId = createProjectId(deviceId)
  /** 个人技能：<dataDir>/skills 交给 DSH 原生 skills 服务；没有该服务时自动跳过 */
  registerRepoSkills(ctx, { skillsDir: paths.skills, log })
  /**
   * 后台整理的模型槽位：登记到 DSH 的辅助模型机制，用户可在「插件 → 格·记忆」里
   * 单独给整理任务选模型与推理强度；宿主没有这个能力时自动退回原逻辑。
   */
  if (bindBackgroundModelSlot(ctx, log)) {
    log.info?.('[personality] 后台整理已接入辅助模型设置（默认跟随会话模型，推理强度取最低）')
  }

  /**
   * 身份以可移植配置 cfg.name / cfg.userName 为准。旧 state.profile 第一次启动时迁进配置；
   * 之后只有 seed / rename（重新出生或改名）才回写配置，普通事件绝不覆盖用户手改的称呼。
   */
  const writeIdentityConfig = (patch, why) => {
    if (!Object.keys(patch).length) return
    try {
      mergeIntoFile(cfg.configFile, patch)
      Object.assign(cfg, patch)
    } catch (error) {
      log.warn?.(`[personality] 身份配置写入失败（${why}）：${error.message}`)
    }
  }
  const syncIdentityAfterEvent = (event) => {
    if (!event || (event.kind !== 'seed' && event.kind !== 'rename' && event.kind !== 'reset')) return
    const profile = getCurrent()?.state?.profile ?? {}
    const patch = {}
    if (event.kind === 'reset') {
      if (event.scope !== 'all') return
      if (cfg.name !== '') patch.name = ''
      if (cfg.userName !== '') patch.userName = ''
    } else {
      const name = String(profile.name ?? '').trim()
      if (name && cfg.name !== name) patch.name = name
      if (event.kind === 'seed') {
        const call = String(profile.userCall ?? '').trim()
        if (call && cfg.userName !== call) patch.userName = call
      }
    }
    writeIdentityConfig(patch, event.kind)
  }

  /** 状态核心：current / refresh / record（见 src/wire/state.js）；落盘防抖在 record 之后触发 */
  const stateCore = createStateCore({
    cfg, dataDir, deviceId, log,
    onRecord: (event) => {
      syncIdentityAfterEvent(event)
      persistSoon()
    },
  })
  const { getCurrent, refresh, record } = stateCore

  // 旧版把名字/称呼只存在 state.profile 里。只在仓库配置缺键时补一次，之后配置优先。
  try {
    const profile = getCurrent()?.state?.profile ?? {}
    const raw = readConfigFile(cfg.configFile)
    const patch = {}
    if (!Object.prototype.hasOwnProperty.call(raw, 'name') && String(profile.name ?? '').trim()) patch.name = String(profile.name).trim()
    if (!Object.prototype.hasOwnProperty.call(raw, 'userName') && String(profile.userCall ?? '').trim()) patch.userName = String(profile.userCall).trim()
    writeIdentityConfig(patch, 'migrate')
  } catch (error) {
    log.warn?.(`[personality] 读取身份配置失败：${error.message}`)
  }
  /** 可选向量检索：默认关；配了地址和模型才建，出错只 warn，永远退回字面检索 */
  const embedder = createEmbedder(cfg.memory?.embedding)
  const vectors = createVectorSync({ embedder, dataDir, refresh: () => refresh(), log })
  /** 会话级开关：某个会话可以单独关掉主动开口（全局仍开） */
  const sessionGate = new SessionGate({
    path: join(cfg.dshHome, 'personality-sessions.json'),
    ttlDays: cfg.proactive?.sessionTtlDays,
  })
  /** 活跃会话表，由下面的 agent/created 订阅填充；会话内开关要用它兜底找当前会话 */
  let tracker

  /** 按会话 id 找 agent；没传 id 就用最近说过话的那个（见 src/wire/host.js） */
  const findAgent = (sessionId) => findAgentIn(ctx.agents, sessionId, () => tracker?.activeId?.())
  const recallContext = createRecallContexts()
  /** 工作记录：这一轮动过手的动作，回合结束时落成 page */
  const worklogBuffer = createWorklogBuffer({ ...WORKLOG, ...(cfg.worklog ?? {}) })
  /** 情节层：连续对话攒成一段事，条件满足时落成 episode 事件（只存摘要） */
  const episodeBuffer = createEpisodeBuffer({ ...EPISODE, ...(cfg.episode ?? {}) })

  /** 落盘 / commit / push 的防抖与清理都在 persistence 里 */
  const persistence = createPersistence({ cfg, dataDir, getCurrent, log, gitReady, deviceId })
  const { persistNow, persistSoon, scheduleCommit } = persistence
  /** 设置保存后要不要顺手 commit，看启动时有没有开 git（保存里把 git 关掉也得先提交这一笔） */
  const gitAtBoot = Boolean(cfg.journal.git)

  // ── 关系自动成长：启动时先结算一次，之后每轮由 conversation 结算 ──
  const settleBond = createBondSettler({ cfg, refresh, record, log })
  settleBond()

  // ── 用户模型整理：每 N 轮 / 空闲 M 分钟后，从最近对话里抽有原话的观察（见 src/wire/userReview.js）──
  let consolidation
  const ledger = createUsageLedger({ cfg, dataDir, log, maintenanceDue: () => consolidation?.maintenanceDue?.() ?? [] })
  consolidation = createConsolidation(ctx, { cfg, dataDir, refresh, record, log, ledger })
  const userReview = createUserReview(ctx, { cfg, dataDir, refresh, record, log, ledger })
  // ── 性格成长整理：每 N 轮 / 空闲 M 分钟后，从最近对话里找有原话证据的长期倾向（见 src/wire/growthReview.js）──
  const growthReview = createGrowthReview(ctx, { cfg, dataDir, refresh, record, log, ledger })

  // ── 对话索引（见 src/wire/sessionIndex.js）──────────────────────────
  const { recallFor, flushWorklog, recordMessage, writeEpisode } = createSessionIndex({
    cfg, record, refresh, getCurrent, vectors, worklogBuffer, episodeBuffer, projectId, sessionCwd, log,
  })

  // ── 记忆（见 src/wire/memory.js）──────────────────────────────────────
  const { noteCue, maybeNudge, foldReminder, loopHint } = createMemoryHooks({
    cfg, record, refresh, embedder, recallContext, projectId, log,
  })

  // ── system prompt：persona + about-user（见 src/wire/prompt.js）──────────
  registerPromptContexts({ ctx, cfg, refresh, recallContext, recallFor, foldReminder, loopHint, projectId, log })

  // ── 主动开口 / 回合收口（见 src/wire/agentHooks.js）──────────────────────
  registerAgentHooks(ctx, {
    claimDaily: ledger.claimProactive,
    cfg, log, worklogBuffer, episodeBuffer, flushWorklog, writeEpisode,
    getConsolidation: () => consolidation, getUserReview: () => userReview, getGrowthReview: () => growthReview,
    refresh, record, sessionGate, sessionCwd,
    setTracker: (next) => { tracker = next },
  })

  // ── 会话命令（见 src/wire/commands.js）──────────────────────────────
  registerCommands({ ctx, cfg, sessionGate, sessionCwd })

  // ── 设置页与客户端 API（见 src/wire/settingsApi.js）──────────────────
  registerSettingsApis({
    ctx, cfg, inlineConfig, getCurrent, deviceId, dataDir,
    usage: () => {
      const usage = ledger.snapshot()
      if (!usage) return null
      usage.status = { userReview: userReview.status(), growthReview: growthReview.status(), ...consolidation.status() }
      return usage
    },
    sessionGate, findAgent, refresh, record, log, projectId,
    reviewUserModel: () => userReview.run({ manual: true, trigger: 'manual' }),
    organizeMemory: (target) => consolidation.organizeScope(target),
    onSaved: () => {
      if (gitAtBoot) scheduleCommit(0, true)
    },
  })

  // ── 对话 → 心情（见 src/wire/conversation.js）──────────────────────────
  registerConversation({ ctx, refresh, record, recordMessage, recallContext, noteCue, maybeNudge, settleBond, log,
    cancelIdle() {
      for (const task of [userReview, growthReview, consolidation]) task.cancelIdle()
    },
  })

  // ── 工具（见 src/wire/toolsWire.js）──────────────────────────────────
  const toolFactory = defineToolOverride ?? hostDefineTool ?? localDefineTool
  registerToolsWire({
    ctx, toolFactory, cfg, dataDir, deviceId, paths, refresh, record, recallContext, findAgent, sessionCwd, projectId, log,
    reviewGrowth: (agent) => growthReview.run({ manual: true, trigger: 'manual', agent }),
  })

  // 启动时把已有 journal 落成 state + PERSONA（首次运行会生成根目录 PERSONA.md）
  persistNow()
  vectors.schedule(3000)
  scheduleCommit(1_500)

  ctx.effect?.(() => () => {
    consolidation.dispose()
    userReview.dispose()
    growthReview.dispose()
    vectors.dispose()
    persistence.dispose()
    projectId.clear?.()
  })

  log.info?.(`[personality] 就绪：${dataDir}（设备 ${deviceId}，阶段 ${getCurrent().state.phase}）`)
}

// 两种 inject 声明方式都写上：bundle loader 读 apply.inject，cordis 也认命名导出。
apply.inject = inject

export default apply
