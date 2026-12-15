/**
 * dsh-personality（人格）—— 从名字开始，慢慢长成自己。
 *
 * 一句话：**事件是唯一真源，性格是慢变量，心情是快变量，语气是它们的投影。**
 *
 *   对话 ──appraise──▶ affect 事件 ──replay──▶ state ──prompt──▶ 这一轮怎么说话
 *                          │                    │
 *                          │                    └── view/PROFILE.md（人看）
 *                          └── journal/<device>/YYYY-MM.jsonl（git 同步）
 *
 * 设计红线（改代码前先读一遍）：
 * 1. 不写 state 到真源：所有写操作都是 append 事件，state.json 只是缓存。
 * 2. 不交互 git：失败只记日志 + 退避，绝不阻塞一轮对话。
 * 3. 心情不碰性格：appraise 只产出 affect；成长必须有 evidence，且限速。
 * 4. 语气不碰事实：prompt 里明确"不确定就说不确定"优先于任何心情档位。
 */
import { join, posix, win32 } from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'

import { DEFAULT_CONFIG, loadConfig } from './src/config.js'
import { ensureDeviceId } from './src/device.js'
import { appendEvent, makeEvent } from './src/journal.js'
import { applyEvent } from './src/replay.js'
import { ensureDirs, journalFingerprint, loadState, personaPaths, readJson, saveState, writeFileAtomic, writeJsonAtomic } from './src/store.js'
import { renderProfile, writeProfile, writeUserModel } from './src/render.js'
import { writeExportZip } from './src/bundle.js'
import { buildInjection, buildUserInjection } from './src/prompt.js'
import { observationLines, observationStats } from './src/observations.js'
import { buildUserModel } from './src/userModel.js'
import { userCall } from './src/call.js'
import { appraise } from './src/appraisal.js'
import { registerPersonaTools } from './src/tools.js'
import { defineTool as localDefineTool } from './src/define-tool.js'
import { detectMend } from './src/bond.js'
import { foldCandidates, isVisible, memoryIndex, memoryStats, strengthOf, truncate } from './src/memory.js'
import { band, baseline, decay, moodSummary } from './src/mood.js'
import { AUTO, autoDraft, detectMemorySignal, hasSensitive, nudgeLine, shouldNudge } from './src/remind.js'
import { createMessageIndex, recallLinesDetailed, scopeIndex } from './src/indexer.js'
import { beginQuery, createRecallContexts, createRecallFilter } from './src/recallContext.js'
import { createEmbedder } from './src/embed.js'
import { loadVectors, searchVectors, syncVectors } from './src/vectors.js'
import { buildGraph } from './src/graph.js'
import { buildHealth } from './src/health.js'
import { WORKLOG, buildWorklogSegment, createWorklogBuffer, mergeWorklog, worklogPath } from './src/worklog.js'
import { EPISODE, createEpisodeBuffer, episodeRecallLine, findEpisodes, loopLine, openLoops } from './src/episode.js'
import { ActivityTracker, ProactiveNudge } from './src/proactive.js'
import { DISTILL, buildDistillPrompt, buildFoldDraft, canRun, nextCounter, parseDistill, pickCandidates } from './src/distill.js'
import { BASIS, buildReviewPrompt, checkBasis, parseReview, pickChecks } from './src/basis.js'
import { SessionGate } from './src/sessions.js'
import { installGraphApi, installSessionApi, installSettingsApi, installUserModelApi } from './src/settings.js'
import { SHIFT } from './src/traits.js'
import { commitAll, createBackoff, ensureRepo, hasRemote, sync } from './src/git.js'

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

/** cordis 的 ctx.logger 是函数（`ctx.logger('name')` 返回 logger），测试里也可能直接给对象。两种都接。 */
function pickLogger(ctx) {
  let candidate = ctx?.logger ?? console
  if (typeof candidate === 'function') {
    try {
      candidate = candidate('persona') ?? console
    } catch {
      candidate = console
    }
  }
  const emit = (level) => (message) => {
    const fn = candidate?.[level]
    if (typeof fn === 'function') return fn.call(candidate, message)
    return console[level === 'debug' || level === 'info' ? 'log' : level]?.(message)
  }
  return { info: emit('info'), warn: emit('warn'), debug: emit('debug') }
}

/**
 * 证据核验：突变/关系变化的 evidence 必须是用户最近真的说过的话。
 * 只认本进程见过的消息（最多 60 条）——重启后缓冲区是空的，那就诚实拒绝，
 * 而不是"看起来像就放行"。
 */
function createEvidenceCheck() {
  const texts = []
  const norm = (value) => String(value ?? '').replace(/\s+/g, '').trim()
  return {
    remember(text) {
      const clean = String(text ?? '').trim()
      if (!clean) return
      texts.push(norm(clean.slice(0, 4000)))
      while (texts.length > SHIFT.evidenceWindow) texts.shift()
    },
    verify(quote) {
      const q = norm(quote)
      if (!q) return false
      return texts.some((text) => text.includes(q))
    },
    size() {
      return texts.length
    },
  }
}

/** content blocks → 纯文本 */
function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

function projectId(cwd) {
  if (!cwd) return undefined
  const windows = /^[a-z]:|^\\\\/i.test(cwd)
  const path = windows ? win32.normalize(cwd).toLowerCase().replace(/\\+$/, '') : posix.normalize(cwd).replace(/\/+$/, '') || '/'
  return createHash('sha256').update(path).digest('hex').slice(0, 24)
}

export function apply(ctx, inlineConfig = {}) {
  const cfg = loadConfig(inlineConfig)
  const log = pickLogger(ctx)
  if (cfg.enabled === false) {
    log.info?.('[personality] enabled=false，跳过')
    return
  }

  const dataDir = cfg.dataDir
  ensureDirs(dataDir)
  const paths = personaPaths(dataDir)
  if (!existsSync(join(dataDir, 'journal', '.gitkeep'))) {
    writeFileSync(join(dataDir, 'journal', '.gitkeep'), '', 'utf8')
  }

  let deviceId
  try {
    deviceId = ensureDeviceId(join(cfg.dshHome, 'personality'), { override: cfg.deviceId })
  } catch (error) {
    log.warn?.(`[personality] deviceId 不可用，改用临时 id：${error.message}`)
    deviceId = `tmp-${process.pid.toString(16)}`
  }

  if (cfg.journal.git) {
    const repo = ensureRepo(dataDir, { remote: cfg.journal.remote || undefined })
    if (!repo.ok) log.warn?.(`[personality] git 初始化失败（不影响记录）：${repo.error}`)
  }

  let current = loadState(dataDir)
  /** journal 指纹：没变就不再扫；自己写事件时同步刷新 */
  let currentFp = journalFingerprint(dataDir)
  /** 自动巩固：空闲计时器 + 每日次数（次数落盘，重启不重置） */
  const distillFile = join(dataDir, 'distill.json')
  let distillTimer = null
  let distillBusy = false
  let basisTimer = null
  let basisBusy = false
  const backoff = createBackoff()
  /** 可选向量检索：默认关；配了地址和模型才建，出错只 warn，永远退回字面检索 */
  const embedder = createEmbedder(cfg.memory?.embedding)
  let vectorStore = embedder ? loadVectors(dataDir, embedder.id) : null
  let vectorTimer = null
  let vectorBusy = false
  /** 会话级开关：某个会话可以单独关掉主动开口（全局仍开） */
  const sessionGate = new SessionGate({
    path: join(cfg.dshHome, 'personality-sessions.json'),
    ttlDays: cfg.proactive?.sessionTtlDays,
  })
  /** 活跃会话表，由下面的 agent/created 订阅填充；会话内开关要用它兜底找当前会话 */
  let tracker

  const sessionCwd = (agent) => agent?.session?.header?.cwd ?? agent?.session?.cwd ?? agent?.cwd

  /**
   * 按会话 id 找 agent：优先查注册表，找不到再扫 roots（有的宿主用
   * session.header.id 而不是 agent.id）。没传 id 就用最近说过话的那个。
   */
  function findAgent(sessionId) {
    const agents = ctx.agents
    if (!agents) return undefined
    const id = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : tracker?.activeId?.()
    if (!id) return undefined
    const direct = typeof agents.get === 'function' ? agents.get(id) : undefined
    if (direct !== undefined) return direct
    const roots = typeof agents.roots === 'function' ? agents.roots() : []
    return roots.find((agent) => agent.id === id || agent.session?.header?.id === id || agent.session?.id === id)
  }
  const recallContext = createRecallContexts()
  let reminderTurn = null
  /** 工作记录：这一轮动过手的动作，回合结束时落成 page */
  const worklogBuffer = createWorklogBuffer({ ...WORKLOG, ...(cfg.worklog ?? {}) })
  /** 情节层：连续对话攒成一段事，条件满足时落成 episode 事件（只存摘要） */
  const episodeBuffer = createEpisodeBuffer({ ...EPISODE, ...(cfg.episode ?? {}) })
  /**
   * 读状态：先比 journal 指纹，没变就直接用内存里的；
   * 变了才重新扫 journal（外部 git pull / 别的进程写过）。
   */
  function refresh() {
    const fp = journalFingerprint(dataDir)
    if (current && fp === currentFp) return current
    current = loadState(dataDir)
    currentFp = fp
    return current
  }

  function persistNow() {
    try {
      const scan = current.scan
      saveState(dataDir, current.state, scan)
      writeProfile(dataDir, current.state, Date.now(), { mood: cfg.mood, userName: cfg.userName })
    } catch (error) {
      log.warn?.(`[personality] 写入 state/PROFILE 失败：${error.message}`)
    }
  }

  let commitTimer = null
  function scheduleCommit(delayMs = cfg.journal.commitDebounceMs) {
    if (!cfg.journal.git) return
    if (commitTimer) return
    commitTimer = setTimeout(() => {
      commitTimer = null
      flushCommit()
    }, Math.max(0, delayMs))
    commitTimer.unref?.()
  }

  let pushTimer = null
  /** push 单独防抖：连着几轮对话只推一次，别每次都去碰网络 */
  function schedulePush() {
    if (!cfg.journal.push || !hasRemote(dataDir)) return
    if (pushTimer) return
    pushTimer = setTimeout(() => {
      pushTimer = null
      doPush()
    }, Math.max(0, cfg.journal.pushDebounceMs))
    pushTimer.unref?.()
  }

  function doPush() {
    if (!cfg.journal.push || !hasRemote(dataDir)) return
    if (!backoff.ready()) return
    const pushed = sync(dataDir, { timeout: cfg.journal.pullTimeoutMs })
    if (!pushed.ok) {
      backoff.fail(pushed.message)
      log.warn?.(`[personality] ${pushed.message}`)
    } else {
      backoff.reset()
    }
  }

  function flushCommit() {
    if (!cfg.journal.git) return
    persistNow()
    const res = commitAll(dataDir, `personality: ${new Date().toISOString().slice(0, 19)}Z`)
    if (!res.ok) {
      log.warn?.(`[personality] git commit 失败：${res.message}`)
      return
    }
    if (res.code === 'nothing') return
    schedulePush()
  }

  let persistTimer = null
  function persistSoon(delayMs = cfg.mood.debounceMs) {
    if (persistTimer) return
    persistTimer = setTimeout(() => {
      persistTimer = null
      persistNow()
      scheduleCommit()
    }, Math.max(0, delayMs))
    persistTimer.unref?.()
  }

  /** 唯一写入口：所有状态变化都从这里进 journal */
  function record(draft) {
    const { kind, when, ...payload } = draft
    const event = makeEvent(kind, deviceId, payload, when instanceof Date ? when : new Date())
    // 先把状态追到最新，再写：这样新事件能直接 apply，不用为一条事件重放整份 journal
    const base = refresh()
    appendEvent(dataDir, deviceId, event)
    const last = base.scan.events[base.scan.events.length - 1]
    const ordered = !last || event.at > last.at || (event.at === last.at && event.id > last.id)
    if (ordered && applyEvent(base.state, event)) {
      base.scan.events.push(event)
      current = base
    } else {
      // 乱序（backdate 的 when）或应用失败：老老实实全量重放
      current = loadState(dataDir, { forceRebuild: true })
    }
    currentFp = journalFingerprint(dataDir)
    persistSoon()
    if (cfg.debug) log.debug?.(`[personality] ${kind} ${JSON.stringify(payload).slice(0, 200)}`)
    return event
  }

  // ── 对话索引 ─────────────────────────────────────────────────────────
  const messageIndexNow = createMessageIndex()
  function recallFor(session, entry, acceptHistory) {
    const { query, kind } = entry
    let skipped = ''
    if (!query.text) skipped = kind === 'ack' ? '确认语' : '无有效主题'
    else if (cfg.memory.recallEnabled === false) skipped = '历史召回已关闭'
    else if (Number(cfg.memory.recallMaxLines ?? 2) <= 0) skipped = '行数上限为零'
    if (skipped) return { text: '', skipped }
    const index = scopeIndex(messageIndexNow(current.scan.events), projectId(session?.header?.cwd),
      session?.header?.id ?? session?.id, query.messageId)
    const vectorHits = query.vector
      ? searchVectors(vectorStore, query.vector, undefined, new Set(index.docs.map(doc => doc.id))) : []
    return recallLinesDetailed(index, query.text, cfg.memory, { vectorHits, acceptHistory, wantsSteps: entry.wantsSteps })
  }

  /**
   * 回合结束：把这一轮动过手的动作落成当天的工作记录。
   * 只记结构化事实（改了什么文件、跑了什么命令），不做语义推断。
   */
  function flushWorklog(agent) {
    if (!agent || cfg.worklog?.enabled === false) return
    const actions = worklogBuffer.take(agent.id)
    const min = Math.max(1, Number(cfg.worklog?.minActions ?? WORKLOG.minActions))
    if (actions.length < min) return
    const now = Date.now()
    const path = worklogPath(sessionCwd(agent), now)
    const prev = refresh().state.pages?.[path]
    if (prev?.forgottenAt) return // 记过又被删掉，就别再复活
    const segment = buildWorklogSegment(actions, now, cfg.worklog ?? WORKLOG)
    const content = mergeWorklog(prev?.content, segment, cfg.worklog ?? WORKLOG)
    const [, day = "", name = ""] = path.split("/")
    try {
      record({
        kind: 'page',
        path,
        title: `${day.slice(5)} · ${name}`,
        content,
        gist: `${actions.length} 步：${actions.slice(0, 2).join("；")}`,
        tags: ['工作记录'],
        salience: 3,
      })
    } catch (error) {
      log.warn?.(`[personality] 写工作记录失败：${error.message}`)
    }
  }

  function recordMessage(role, text, session) {
    if (cfg.journal?.recordMessages === false) return null
    const clean = String(text ?? '').trim().slice(0, 2000)
    if (!clean) return null
    const sessionId = session?.header?.id ?? session?.id ?? null
    const cwd = session?.header?.cwd
    const safe = hasSensitive(clean) ? '[已过滤：含密钥或隐私信息]' : clean
    const event = record({ kind: 'message', role, text: safe, session: sessionId, project: projectId(cwd) })
    scheduleVectorSync()
    noteEpisode(sessionId ?? 'default', role, safe, event)
    return event
  }

  /** 把一条消息喂给情节缓冲；攒够一段就落一条 episode 事件。 */
  function noteEpisode(sessionId, role, text, event) {
    if (cfg.episode?.enabled === false || !event) return
    try {
      const closed = episodeBuffer.record(
        sessionId,
        { id: event.id, role, text, project: event.project, atMs: Date.parse(event.at) || Date.now() },
        refresh().state.mood,
      )
      writeEpisode(closed)
    } catch (error) {
      log.warn?.(`[personality] 归纳情节失败：${error.message}`)
    }
  }

  function writeEpisode(episode) {
    if (!episode) return
    try {
      // episode.id 放进 episodeId：事件自己的 id 由 journal 分配，不能被覆盖
      const { id: episodeId, ...rest } = episode
      record({ kind: 'episode', episodeId, ...rest })
    } catch (error) {
      log.warn?.(`[personality] 写情节失败：${error.message}`)
    }
  }

  /** 向量同步：异步、可失败，失败只是少一路召回 */
  function scheduleVectorSync(delayMs = 1500) {
    if (!embedder || vectorTimer) return
    vectorTimer = setTimeout(() => {
      vectorTimer = null
      void syncVectorStore()
    }, delayMs)
    vectorTimer.unref?.()
  }

  async function syncVectorStore() {
    if (!embedder || vectorBusy) return
    vectorBusy = true
    try {
      const base = refresh()
      const messages = (base.scan?.events ?? []).filter((event) => event.kind === 'message')
      vectorStore = await syncVectors({ dataDir, messages, embedder, store: vectorStore })
      log.debug?.(`[personality] 向量已同步：${vectorStore.items.length} 条`)
    } catch (error) {
      log.warn?.(`[personality] 向量同步失败（继续用字面检索）：${error.message}`)
    } finally {
      vectorBusy = false
    }
  }

  // ── 记忆 ─────────────────────────────────────────────────────────────
  // 索引里被"这句话"带出来的页，记一次弱召回；同一页 6 小时内只记一次，
  // 免得每轮都刷一条事件。常被提起的事，强度会慢慢升上去。
  function noteCue(text, session, messageId) {
    const { text: lastCue } = beginQuery(recallContext(session), text, messageId, embedder,
      (error) => log.warn?.(`[personality] 查询向量失败：${error.message}`), projectId(session?.header?.cwd))
    if (!lastCue) return
    const { state } = refresh()
    const index = memoryIndex(state, Date.now(), lastCue, { ...cfg.memory, cwd: session?.header?.cwd })
    const now = Date.now()
    for (const item of index.selected) {
      if (item.via !== 'hit') continue
      const page = state.pages[item.path]
      if (!page) continue
      const last = page.lastRecallAt ? Date.parse(page.lastRecallAt) : 0
      if (Number.isFinite(last) && now - last < cfg.memory.weakRecallHours * 3600_000) continue
      record({ kind: 'recall', path: item.path, via: 'inject' })
    }
  }

  /** 最近一次写观察的时间：偏好 / 习惯类提醒只看它 */
  function latestObserveAt(state) {
    let latest = 0
    for (const item of Object.values(state.observations ?? {})) {
      const at = Date.parse(item.updatedAt ?? item.at ?? '')
      if (Number.isFinite(at) && at > latest) latest = at
    }
    return latest || null
  }

  function latestWriteAt(state) {
    let latest = 0
    for (const page of Object.values(state.pages ?? {})) {
      const at = Date.parse(page.updatedAt ?? page.at ?? '')
      if (Number.isFinite(at) && at > latest) latest = at
    }
    for (const item of Object.values(state.observations ?? {})) {
      // 自动草稿是低置信度的，不能当成「已经记过了」把页面提醒压掉
      if (item.why === 'auto') continue
      const at = Date.parse(item.updatedAt ?? item.at ?? '')
      if (Number.isFinite(at) && at > latest) latest = at
    }
    return latest || null
  }

  /**
   * 用户这句话像长期偏好/约定时，排一条注入提醒。
   * 只在「同类没提过、过了冷却、最近没写过」时排；不按次数硬掐。
   */
  /**
   * 自动草稿：用户说出偏好/习惯/约定/边界时，直接记一条低置信度观察，
   * 原话当证据，对话里什么都不说。同样的 key+value 已存在就跳过。
   */
  function autoObserve(signal, text, signalSeen) {
    if (cfg.memory?.autoObservation === false) return
    const now = Date.now()
    const entry = signalSeen.get(signal.key) ?? { count: 0, firstAt: now }
    if (now - entry.firstAt > AUTO.windowMinutes * 60_000) {
      entry.count = 0
      entry.firstAt = now
    }
    entry.count += 1
    signalSeen.set(signal.key, entry)
    if (entry.count < AUTO.minCount) return

    const draft = autoDraft(signal, text)
    if (!draft?.value) return
    const { state } = refresh()
    const dup = Object.values(state.observations ?? {}).some(
      (item) => item.key === draft.key && item.value === draft.value,
    )
    if (dup) return
    record({ kind: 'observation', ...draft, why: 'auto' })
    log.debug?.(`[personality] 自动记了一条观察：${draft.key}`)
  }

  function maybeNudge(text, entry) {
    const { lastNudgeAt, nudgedKeys, nudgeCount } = entry
    const signal = detectMemorySignal(text)
    if (!signal) return
    const now = Date.now()
    autoObserve(signal, text, entry.signalSeen)
    const { state } = refresh()
    const ok = shouldNudge({
      signalKey: signal.key,
      lastNudgeAt,
      nudgedKeys,
      lastWriteAt: latestWriteAt(state),
      lastObserveAt: latestObserveAt(state),
      now,
      config: cfg.memory,
      count: nudgeCount,
    })
    if (!ok) return
    nudgedKeys.add(signal.key)
    entry.lastNudgeAt = now
    entry.nudgeCount += 1
    entry.pendingNudge = { key: signal.key, label: signal.label }
  }

  /**
   * 折叠提醒：只提醒，不替模型压——摘要要用当前对话的上下文写，后台拿不到。
   * 每 foldEveryTurns 轮最多提一次；模型不接，下一轮就过去了。
   */
  function foldReminder(state, now) {
    if (!(cfg.memory.foldEveryTurns > 0)) return null
    const turns = state.stats?.userTurns ?? 0
    if (turns === 0 || turns % cfg.memory.foldEveryTurns !== 0) return null
    if (reminderTurn === turns) return null
    const groups = foldCandidates(state, now, cfg.memory)
    if (!groups.length) return null
    reminderTurn = turns
    const group = groups[0]
    const more = group.paths.length > 4 ? ' 等' : ''
    return `记忆整理：标签「${group.tag}」有 ${group.paths.length} 条旧记忆可以压成一条（${group.paths.slice(0, 4).join('、')}${more}），要整理就调 persona_digest。`
  }

  /**
   * 未闭环提醒：上次有件事没接上。
   * 每 loopEveryTurns 轮最多提一次，同一段只提一次；宁可少提，不提错。
   */
  function loopHint(state, now, scope, entry) {
    const every = Number(cfg.memory?.loopEveryTurns ?? 0)
    if (!(every > 0)) return ''
    if (!entry.turn || entry.turn % every !== 0 || entry.loopTurn === entry.turn) return ''
    const loop = openLoops(state, { nowMs: now, maxItems: 1, scope })[0]
    if (!loop || entry.loopSeen.has(loop.id)) return ''
    entry.loopTurn = entry.turn
    entry.loopSeen.add(loop.id)
    return loopLine(loop, now)
  }

  // ── system prompt：人格 + 心情 + 这一档的说话方式 ───────────────────────
  ctx.systemPrompt.context({
    name: 'persona',
    order: cfg.prompt.order,
    interpolate: false,
    text: ({ session } = {}) => {
      try {
        const { state } = refresh()
        const now = Date.now()
        const entry = recallContext(session)
        const { text: lastCue } = entry.query
        const index = memoryIndex(state, now, lastCue, { ...cfg.memory, subject: 'self', cwd: session?.header?.cwd })
        const nudge = entry.pendingNudge ? nudgeLine(entry.pendingNudge) : ''
        entry.pendingNudge = null
        const reminder = foldReminder(state, now)
        const filter = createRecallFilter(entry)
        const { text: recall, ...counts } = recallFor(session, entry, filter.acceptHistory)
        const options = { reminder, nudge, mood: cfg.mood, userName: cfg.userName }
        // 这句话聊到过的旧情节：给一行「上次聊到」，比只给记忆目录更有上下文
        const scope = { project: projectId(session?.header?.cwd), session: session?.header?.id ?? session?.id }
        const episodeHits = lastCue ? findEpisodes(state, lastCue, { nowMs: now, limit: 2, minScore: 0.34, scope }) : []
        const selectedEpisodes = episodeHits.filter(filter.acceptEpisode)
        if (selectedEpisodes.length) {
          options.episode = `【上次】${selectedEpisodes.map((item) => episodeRecallLine(item, now)).join('；')}`
        }
        options.loop = loopHint(state, now, scope, entry)
        // 预算裁剪交给 buildInjection：按段落优先级丢，超了也是先丢提醒、再丢情节、最后才硬截
        const prompt = buildInjection(state, now, {
          ...options,
          memory: index.text,
          recall,
          maxChars: Number(cfg.prompt.maxChars) || 0,
        })
        // 两段均整块裁剪。只保存本插件最终返回的计数，不保存提示词或候选原文。
        if (entry.turn && state.phase === 'active') {
          const injected = recall && prompt.includes(recall) ? counts.finalHits : 0
          const episodeInjected = options.episode && prompt.includes(options.episode) ? selectedEpisodes.length : 0
          filter.finish(injected > 0, episodeInjected > 0)
          entry.debug = {
            ...counts, ...filter.counts, turn: entry.turn, kind: entry.kind, topicTurn: entry.query.turn,
            project: entry.project, at: new Date(now).toISOString(),
            injected, episodes: episodeHits.length, episodeSelected: selectedEpisodes.length, episodeInjected,
          }
        }
        return prompt
      } catch (error) {
        log.warn?.(`[personality] 生成注入块失败：${error.message}`)
        return ''
      }
    },
  })

  // ── system prompt：关于老大的观察（单独一块、单独预算，可整体关掉） ─────
  ctx.systemPrompt.context({
    name: 'about-user',
    order: Number(cfg.prompt.userOrder) || 131,
    interpolate: false,
    text: ({ session } = {}) => {
      try {
        const { state } = refresh()
        if (state.phase === 'seed') return ''
        const index = memoryIndex(state, Date.now(), recallContext(session).query.text, {
          ...cfg.memory,
          cwd: session?.header?.cwd,
          subject: 'user',
          header: `【关于${userCall(state, cfg.userName)}】你观察到的事（不是他自己说的）：`,
        })
        const text = buildUserInjection(state, {
          memory: [observationLines(state).join('\n'), index.text].filter(Boolean).join('\n'),
        })
        const cap = Number(cfg.prompt.userMaxChars) || 0
        return cap > 0 && text.length > cap ? `${text.slice(0, Math.max(1, cap - 1))}…` : text
      } catch (error) {
        log.warn?.(`[personality] 生成用户模型块失败：${error.message}`)
        return ''
      }
    },
  })

  // ── 主动开口 / 回合收口 ───────────────────────────────────────────────
  // 每个 agent 自己订阅工具结果与回合结束：DSH 的 tools/result 是按 agent 作用域
  // 分发的，挂在根 ctx 上收不到。主动开口只对用户会话生效，子 agent 不会打扰。
  const hookedAgents = new WeakSet()

  /** 给一个 agent 挂上回合收口（工作记录 / 情节 / 自动巩固）。 */
  function attachAgentHooks(agent) {
    if (!agent || !agent.id || hookedAgents.has(agent)) return
    if (typeof agent.ctx?.on !== 'function') return
    hookedAgents.add(agent)
    try {
      const install = () => {
        let offTool = () => {}
        let offStop = () => {}
        try {
          offTool = agent.ctx.on('tools/result', (exec) => {
            try {
              if (cfg.worklog?.enabled === false) return
              const agentId = exec?.agent?.id ?? agent.id
              worklogBuffer.record(agentId, exec?.name, exec?.arguments)
            } catch (error) {
              log.warn?.(`[personality] 记录工具调用失败：${error.message}`)
            }
          })
        } catch (error) {
          log.warn?.(`[personality] 订阅 tools/result 失败：${error.message}`)
        }
        try {
          offStop = agent.ctx.on('agent/turn-stopping', (payload) => {
            const target = payload?.agent ?? agent
            try {
              flushWorklog(target)
            } catch (error) {
              log.warn?.(`[personality] 回合结束时写工作记录失败：${error.message}`)
            }
            try {
              for (const episode of episodeBuffer.flushAll(Date.now())) writeEpisode(episode)
            } catch (error) {
              log.warn?.(`[personality] 回合结束时封情节失败：${error.message}`)
            }
            try {
              armDistill()
              armBasisCheck()
              autoDefragIndex()
            } catch (error) {
              log.warn?.(`[personality] 安排自动巩固失败：${error.message}`)
            }
          })
        } catch (error) {
          log.warn?.(`[personality] 订阅 agent/turn-stopping 失败：${error.message}`)
        }
        return () => {
          try {
            offTool?.()
          } catch {
            // 已经断了就算了
          }
          try {
            offStop?.()
          } catch {
            // 已经断了就算了
          }
        }
      }
      // 正常走 effect 拿清理函数；个别会话上下文没有 effect 时直接挂，别让收口静默失效
      if (typeof agent.ctx.effect === 'function') agent.ctx.effect(install)
      else install()
    } catch (error) {
      log.warn?.(`[personality] 挂回合收口失败：${error.message}`)
    }
  }

  ctx.effect?.(() => {
    const agents = ctx.agents
    const trackerLocal = agents && typeof agents.list === 'function'
      ? new ActivityTracker({ agents, logger: log })
      : null
    if (trackerLocal) tracker = trackerLocal

    // 插件是热加载的，已有的会话不会再触发 agent/created，得补挂一次。
    const attachExisting = () => {
      try {
        for (const agent of agents?.list?.() ?? []) {
          if (!agent) continue
          attachAgentHooks(agent)
          trackerLocal?.attach(agent)
        }
      } catch (error) {
        log.warn?.(`[personality] 遍历已有会话失败：${error.message}`)
      }
    }
    attachExisting()

    if (typeof ctx.on !== 'function') return () => trackerLocal?.dispose()
    let off = () => {}
    try {
      off = ctx.on('agent/created', ({ agent } = {}) => {
        try {
          if (!agent) return
          attachAgentHooks(agent)
          if (!trackerLocal) return
          trackerLocal.attach(agent)
          const nudge = new ProactiveNudge(agent, {
            readConfig: () => cfg.proactive,
            getState: () => refresh().state,
            getMemory: () => cfg.memory,
            userName: () => cfg.userName,
            record,
            agents,
            tracker: trackerLocal,
            logger: log,
            lockPath: join(cfg.dshHome, 'proactive-cooldown.json'),
            pollIntervalMs: cfg.proactive?.pollIntervalMs,
            isEnabled: () => sessionGate.proactiveEnabled(agent.id, cfg.proactive?.enabled !== false, sessionCwd(agent)),
          })
          agent.ctx?.effect?.(() => {
            nudge.start()
            return () => nudge.dispose()
          })
        } catch (error) {
          log.warn?.(`[personality] 挂主动开口失败：${error.message}`)
        }
      })
    } catch (error) {
      log.warn?.(`[personality] 订阅 agent/created 失败：${error.message}`)
    }
    return () => {
      try {
        off?.()
      } catch {
        // 已经断了就算了
      }
      trackerLocal.dispose()
    }
  }, 'personality.agent-hooks()')

  // ── 会话命令 ─────────────────────────────────────────────────────────
  // `/personality proactive on|off|status|clear`：只影响当前会话，不动全局配置。
  ctx.inject?.(['commands'], (cmdCtx) => {
    const register = () =>
      cmdCtx.commands?.register?.({
        name: 'personality',
        description: '人格：本会话的主动开口开关（/personality proactive on|off|status）',
        handler: ({ agent, rawInput } = {}) => {
          try {
            const id = agent?.id
            if (!id) return { kind: 'error', text: '拿不到当前会话 id，没法记住这个开关。' }
            const arg = String(rawInput ?? '').trim().toLowerCase()
            const globalOn = cfg.proactive?.enabled !== false
            const cwd = sessionCwd(agent)
            if (!arg || arg === 'status' || arg === 'proactive status') {
              const status = sessionGate.describe(id, globalOn, cwd)
              const overrideText = status.override === undefined ? '默认' : status.override ? '显式开' : '显式关'
              const workspaceText = status.workspaceDisabled ? '，此工作区默认关' : ''
              return {
                kind: 'success',
                text: `主动开口：${status.effective ? '开' : '关'}（本会话${overrideText}${workspaceText}，全局${globalOn ? '开' : '关'}）`,
              }
            }
            if (arg === 'on' || arg === 'proactive on') {
              sessionGate.setOverride(id, true)
              return { kind: 'success', text: '本会话已允许主动开口。' }
            }
            if (arg === 'off' || arg === 'proactive off') {
              sessionGate.setOverride(id, false)
              return { kind: 'success', text: '本会话已关闭主动开口（全局配置不变）。' }
            }
            if (arg === 'clear' || arg === 'reset') {
              sessionGate.clearOverride(id)
              return { kind: 'success', text: '已清掉本会话的覆盖，回到全局默认。' }
            }
            if (arg === 'workspace off' || arg === 'workspace-off' || arg === 'workspace on' || arg === 'workspace-on') {
              const off = arg === 'workspace off' || arg === 'workspace-off'
              if (!sessionGate.setWorkspace(cwd, off)) {
                return { kind: 'error', text: '这个会话没有工作区目录，改不了工作区默认。' }
              }
              return { kind: 'success', text: off ? '此工作区默认关闭主动开口。' : '此工作区默认开启主动开口。' }
            }
            return { kind: 'error', text: '用法：/personality proactive on | off | status | clear | workspace on | workspace off' }
          } catch (error) {
            return { kind: 'error', text: `会话开关失败：${error.message}` }
          }
        },
      })
    if (typeof cmdCtx.effect === 'function') {
      cmdCtx.effect(() => {
        const dispose = register()
        return () => dispose?.()
      }, 'personality.command()')
    } else {
      register()
    }
  })

  // ── 设置页 ────────────────────────────────────────────────────────────
  // 客户端读写的就是 $DSH_HOME/personality.json；写完 reload 把 cfg 就地更新，下一轮生效。
  // dataDir / deviceId / prompt.order / journal.git 启动时已经定下，UI 上标「需重启」。
  function reloadConfig() {
    Object.assign(cfg, loadConfig(inlineConfig))
    log.info?.(`[personality] 配置已重载：${cfg.configFile}`)
  }

  installSettingsApi(ctx, {
    file: cfg.configFile,
    getConfig: () => cfg,
    getDefaults: () => DEFAULT_CONFIG,
    reload: reloadConfig,
    status: () => {
      const stats = memoryStats(current.state)
      const now = Date.now()
      const moodNow = decay(
        current.state.mood ?? {},
        baseline(current.state.traits ?? {}),
        now,
        Number(cfg.mood?.halfLifeHours ?? 6),
      )
      return {
        phase: current.state.phase,
        turns: current.state.stats?.userTurns ?? 0,
        events: current.state.stats?.events ?? 0,
        deviceId,
        dataDir,
        memories: memoryStats(current.state, 'self').visible,
        userMemories: memoryStats(current.state, 'user').visible,
        observations: observationStats(current.state).count,
        folded: stats.folded,
        episodes: Object.keys(current.state.episodes ?? {}).length,
        mood: {
          v: moodNow.v,
          e: moodNow.e,
          t: moodNow.t,
          label: band(moodNow).label,
          summary: moodSummary(moodNow),
        },
        health: buildHealth(current.state, now, { memory: cfg.memory }),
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

  // ── 对话 → 心情 ───────────────────────────────────────────────────────
  // 只认 source.kind === 'user'：skill 注入、goal 续跑、文件变更通知都不是"老大说话"。
  //
  // 裂痕的缓和走对话本身：用户道歉/示好、或自己道歉，都会自动记一条 mend 事件，
  // 把热度一点点浇灭。不需要谁去点"修复"按钮，但也不会凭空自己好。
  function mendFrom(text, role) {
    const { state } = refresh()
    if (!state.bond?.rift) return
    const signal = detectMend(text, role)
    if (!signal) return
    record({ kind: 'bond', action: 'mend', delta: signal.delta, why: signal.why, role })
  }

  ctx.on('session/event', (session, event) => {
    try {
      if (event?.type === 'assistant/message') {
        const text = textOf(event.data?.message?.content)
        if (!text) return
        recordMessage('assistant', text, session)
        mendFrom(text, 'assistant')
        return
      }
      if (event?.type !== 'user/message') return
      const data = event.data ?? {}
      if (data.source?.kind !== 'user') return
      const text = textOf(data.content)
      if (!text) return
      // 先取上一轮时间，再记录消息：否则记录本身会刷新 lastEventAt，把"隔了多久"的信号抹掉
      const before = refresh().state
      const prevAt = before.stats?.lastEventAt ? Date.parse(before.stats.lastEventAt) : null
      const message = recordMessage('user', text, session)
      const entry = recallContext(session)
      const cwd = session?.header?.cwd
      if (!entry.evidence || entry.cwd !== cwd) {
        entry.cwd = cwd
        entry.evidence = createEvidenceCheck()
        entry.signalSeen = new Map()
        entry.loopSeen = new Set()
        entry.pendingNudge = null
        entry.nudgedKeys.clear()
        entry.lastNudgeAt = entry.nudgeCount = 0
      }
      entry.evidence.remember(text)
      mendFrom(text, 'user')

      const { state } = refresh()
      if (state.phase !== 'active') return

      const now = Date.now()
      const signal = appraise({ text, role: 'user', at: now, prevAt })
      record({
        kind: 'affect',
        when: new Date(now),
        signal: { v: signal.v, e: signal.e, t: signal.t },
        why: signal.why,
        role: 'user',
      })
      noteCue(text, session, message?.id)
      maybeNudge(text, entry)
    } catch (error) {
      log.warn?.(`[personality] 处理对话事件失败：${error.message}`)
    }
  })

  // ── 自动巩固 ─────────────────────────────────────────────────────────
  /** 回合结束、"安静"一阵之后，把冷下来的旧记忆压成一条摘要 */
  function armBasisCheck() {
    const options = { ...BASIS, ...(cfg.basis ?? {}) }
    if (options.enabled === false) return
    const minutes = Number(options.checkMinutes)
    if (!(minutes > 0)) return
    try {
      if (basisTimer) clearTimeout(basisTimer)
    } catch {
      // 计时器已经没了
    }
    basisTimer = setTimeout(() => {
      void runBasisCheck()
    }, minutes * 60 * 1000)
    basisTimer?.unref?.()
  }

  /**
   * 巡一遍带依据的记忆：文件在不在、符号还在不在、文件动没动过。
   * 只写「状态变了」的事件，不写流水；missing 只标记不判死（可能只是换了台机器）。
   */
  async function runBasisCheck() {
    if (basisBusy) return
    const options = { ...BASIS, ...(cfg.basis ?? {}) }
    if (options.enabled === false) return
    basisBusy = true
    try {
      const pages = pickChecks(refresh().state, Date.now(), { ...options, requireBound: true })
      const dirty = []
      for (const page of pages) {
        let checked
        try {
          checked = checkBasis(page, { limits: options })
        } catch (error) {
          log.warn?.(`[personality] 核对依据失败：${error.message}`)
          continue
        }
        if (checked.state === 'none') continue
        if (checked.state !== (page.basisState ?? null)) {
          record({ kind: 'basis-check', path: page.path, state: checked.state })
        }
        if (checked.state === 'gone' || checked.state === 'changed') dirty.push({ page, checked })
      }
      if (!dirty.length) return
      const llm = ctx.get?.('llm')
      const selection = ctx.get?.('agentDefaultModel')?.currentSelection?.()
      const provider = selection?.provider ?? selection?.selection?.provider
      const model = selection?.model ?? selection?.selection?.model
      if (!llm?.stream || !provider || !model) return
      for (const { page, checked } of dirty.slice(0, Math.max(1, Number(options.maxReviews) || 1))) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 60 * 1000)
        try {
          const { system, user } = buildReviewPrompt(page, checked, options)
          let text = ''
          for await (const chunk of llm.stream({
            provider,
            model,
            system,
            messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
            maxTokens: 200,
            temperature: 0,
            signal: controller.signal,
            purpose: 'personality-basis',
          })) {
            if (chunk?.type === 'text-delta') text += chunk.text ?? ''
          }
          const verdict = parseReview(text)
          if (verdict.decision === 'keep') {
            record({ kind: 'basis-check', path: page.path, state: 'ok' })
          } else if (verdict.decision === 'update') {
            record({ kind: 'basis-check', path: page.path, state: 'ok', basis: { ...verdict.basis, repo: page.basis.repo } })
          } else if (verdict.decision === 'drop') {
            record({
              kind: 'invalidate',
              path: page.path,
              why: `依据没了：${verdict.why}`.slice(0, 200),
            })
          }
          log.info?.(`[personality] 核对依据：${page.path} → ${verdict.decision}`)
        } catch (error) {
          log.warn?.(`[personality] 复核依据失败（没改任何东西）：${error.message}`)
        } finally {
          clearTimeout(timer)
        }
      }
    } finally {
      basisBusy = false
    }
  }


  /**
   * 索引排队时的确定性整理：没调模型也能腾位置。
   * 只在「有页进不了索引」时，挑同标签里最冷的一组合成 digest 页，原页标记被取代。
   */
  let lastAutoDefragAt = 0
  function autoDefragIndex() {
    if (cfg.memory?.autoDefrag === false) return
    const now = Date.now()
    if (lastAutoDefragAt && now - lastAutoDefragAt < 30 * 60_000) return
    const state = refresh().state
    const index = memoryIndex(state, now, '', cfg.memory)
    if (index.candidates <= index.selected.length) return

    const inIndex = new Set(index.selected.map((entry) => entry.path))
    const groups = new Map()
    for (const page of Object.values(state.pages ?? {})) {
      if (!page?.path || inIndex.has(page.path)) continue
      if (!isVisible(page)) continue
      if (page.kind === 'fold' || page.source === 'digest') continue
      if (page.salience === 1 || page.pinned) continue
      const tag = (page.tags ?? []).map((item) => String(item).trim()).find(Boolean)
      if (!tag) continue
      const list = groups.get(tag) ?? []
      list.push(page)
      groups.set(tag, list)
    }

    const group = [...groups.entries()]
      .filter(([, pages]) => pages.length >= 2)
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0]
    if (!group) return

    const picked = group[1]
      .sort((a, b) => strengthOf(a, now, cfg.memory) - strengthOf(b, now, cfg.memory))
      .slice(0, 4)
    const lines = []
    for (const page of picked) {
      const text = truncate(`${page.title ?? page.path}：${page.gist ?? page.content ?? ''}`.replace(/\s+/g, ' '), 56)
      if (text && !lines.includes(text)) lines.push(text)
    }
    if (lines.length < 2) return

    const draft = buildFoldDraft(state, picked, lines, now, cfg.distill)
    record({ ...draft, why: 'auto-queue' })
    lastAutoDefragAt = now
    log.info?.(`[personality] 索引排队，自动合并 ${picked.length} 条到 ${draft.into}`)
  }

  function armDistill() {
    if (cfg.distill?.enabled === false) return
    const minutes = Number(cfg.distill?.idleMinutes ?? DISTILL.idleMinutes)
    if (!(minutes > 0)) return
    if (distillTimer) clearTimeout(distillTimer)
    distillTimer = setTimeout(() => {
      distillTimer = null
      void runDistill()
    }, minutes * 60 * 1000)
    distillTimer.unref?.()
  }

  /** 用宿主默认模型压一次；模型不可用就安静退出，绝不写半条 */
  async function runDistill() {
    if (distillBusy) return
    const options = { ...DISTILL, ...(cfg.distill ?? {}) }
    if (options.enabled === false) return
    const counter = readJson(distillFile, null)
    if (!canRun(counter, Date.now(), options).ok) return
    let pages = []
    try {
      pages = pickCandidates(refresh().state, Date.now(), options)
    } catch (error) {
      log.warn?.(`[personality] 巩固挑选失败：${error.message}`)
      return
    }
    if (pages.length < Number(options.minCandidates)) return
    const llm = ctx.get?.('llm')
    const selection = ctx.get?.('agentDefaultModel')?.currentSelection?.()
    const provider = selection?.provider ?? selection?.selection?.provider
    const model = selection?.model ?? selection?.selection?.model
    if (!llm?.stream || !provider || !model) {
      log.warn?.('[personality] 没有可用的模型，自动巩固跳过')
      return
    }
    distillBusy = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 60 * 1000)
    try {
      const { system, user } = buildDistillPrompt(pages, options)
      let text = ''
      for await (const chunk of llm.stream({
        provider,
        model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
        maxTokens: 600,
        temperature: 0.3,
        signal: controller.signal,
        purpose: 'personality-distill',
      })) {
        if (chunk?.type === 'text-delta') text += chunk.text ?? ''
      }
      const lines = parseDistill(text, options)
      if (lines.length < 2) return
      const draft = buildFoldDraft(refresh().state, pages, lines, Date.now(), options)
      record(draft)
      writeJsonAtomic(distillFile, nextCounter(counter, Date.now()))
      log.info?.(`[personality] 自动巩固了 ${pages.length} 条旧记忆 → ${draft.title}`)
    } catch (error) {
      log.warn?.(`[personality] 自动巩固失败（没写任何东西）：${error.message}`)
    } finally {
      clearTimeout(timer)
      distillBusy = false
    }
  }

  // ── 工具 ─────────────────────────────────────────────────────────────

  // 工具注册必须同步：宿主 defineTool 解析不到时退回本地实现，
  // 绝不能让工具静默消失（注入还在、模型却写不了记忆）。
  const toolFactory = defineToolOverride ?? hostDefineTool ?? localDefineTool
  try {
    registerPersonaTools(ctx, toolFactory, {
      dataDir,
      deviceId,
      refresh,
      record,
      verifyEvidence: (quote, id) => recallContext.peek(id)?.evidence?.verify(quote) ?? false,
      getConfig: () => cfg,
      render: (state) => renderProfile(state, Date.now(), { mood: cfg.mood, userName: cfg.userName }),
      writeExport: (text) => {
        const file = join(paths.view, 'EXPORT.md')
        writeFileAtomic(file, text)
        return file
      },
      writeUserModel: (state) => writeUserModel(dataDir, state, Date.now(), { mood: cfg.mood, userName: cfg.userName }),
      repo: id => id ? recallContext.peek(id)?.cwd ?? sessionCwd(findAgent(id)) : undefined,
      getRecallDebug: recallContext.readDebug,
      writeExportZip: (state) => writeExportZip(dataDir, state, Date.now(), { mood: cfg.mood, userName: cfg.userName }),
      userName: () => cfg.userName,
    })
    log.info?.('[personality] 工具已注册：persona_state / persona_seed / persona_pin / persona_bond / persona_shift / persona_remember / persona_observe / persona_recall / persona_digest / persona_forget / persona_reset / persona_export')
  } catch (error) {
    log.warn?.('[personality] 工具注册失败：' + error.message)
  }

  // 启动时把已有 journal 落成 state + PROFILE（首次运行会生成 view/PROFILE.md）
  persistNow()
  scheduleVectorSync(3000)
  scheduleCommit(1_500)

  ctx.effect?.(() => () => {
    if (persistTimer) clearTimeout(persistTimer)
    if (commitTimer) clearTimeout(commitTimer)
    if (pushTimer) clearTimeout(pushTimer)
    if (vectorTimer) clearTimeout(vectorTimer)
    persistNow()
    if (cfg.journal.git) {
      commitAll(dataDir, 'personality: shutdown flush')
      doPush()
    }
  })

  log.info?.(`[personality] 就绪：${dataDir}（设备 ${deviceId}，阶段 ${current.state.phase}）`)
}

// 两种 inject 声明方式都写上：bundle loader 读 apply.inject，cordis 也认命名导出。
apply.inject = inject

export default apply
