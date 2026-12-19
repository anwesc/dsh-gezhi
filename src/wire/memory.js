/**
 * 记忆：弱召回记账、偏好提醒（含自动草稿观察）、折叠提醒、未闭环提醒。
 * 只依赖 record/refresh 两个口子，不直接碰 journal。
 */
import { foldCandidates, memoryIndex } from '../memory.js'
import { AUTO, autoDraft, detectMemorySignal, shouldNudge } from '../remind.js'
import { beginQuery } from '../recallContext.js'
import { loopLine, openLoops } from '../episode.js'

/** 最近一次写观察的时间：偏好 / 习惯类提醒只看它 */
export function latestObserveAt(state) {
  let latest = 0
  for (const item of Object.values(state.observations ?? {})) {
    const at = Date.parse(item.updatedAt ?? item.at ?? '')
    if (Number.isFinite(at) && at > latest) latest = at
  }
  return latest || null
}

export function latestWriteAt(state) {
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
 * @param {{ cfg: object, record: Function, refresh: Function, embedder: any,
 *   recallContext: Function, projectId: Function, log: any }} deps
 */
export function createMemoryHooks({ cfg, record, refresh, embedder, recallContext, projectId, log }) {
  let reminderTurn = null

  // 索引里被"这句话"带出来的页，记一次弱召回；同一页 weakRecallHours 内只记一次，
  // 免得每轮都刷一条事件。常被提起的事，强度会慢慢升上去。
  function noteCue(text, session, messageId) {
    const { text: lastCue } = beginQuery(recallContext(session), text, messageId, embedder,
      (error) => log.warn?.(`[personality] 查询向量失败：${error.message}`), projectId(session?.header?.cwd))
    if (!lastCue) return
    const { state } = refresh()
    const cwd = session?.header?.cwd
    const index = memoryIndex(state, Date.now(), lastCue, { ...cfg.memory, cwd, workspace: projectId(cwd) })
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

  /**
   * 用户这句话像长期偏好/约定时，排一条注入提醒。
   * 只在「同类没提过、过了冷却、最近没写过」时排；不按次数硬掐。
   */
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
  function foldReminder(state, now, options = {}) {
    if (!(cfg.memory.foldEveryTurns > 0)) return null
    const turns = state.stats?.userTurns ?? 0
    if (turns === 0 || turns % cfg.memory.foldEveryTurns !== 0) return null
    if (reminderTurn === turns) return null
    const groups = foldCandidates(state, now, { ...cfg.memory, cwd: options.cwd, workspace: options.workspace })
    if (!groups.length) return null
    reminderTurn = turns
    const group = groups[0]
    const more = group.paths.length > 4 ? ' 等' : ''
    const where = group.scope === 'workspace' ? '当前工作区' : '全局'
    return `记忆整理：${where}标签「${group.tag}」有 ${group.paths.length} 条旧记忆可以压成一条（${group.paths.slice(0, 4).join('、')}${more}），要整理就调 persona_digest。`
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

  return { noteCue, maybeNudge, foldReminder, loopHint }
}
