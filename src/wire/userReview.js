/**
 * 用户模型整理的后台接线：按回合数 / 空闲计时触发，调当前模型，再做证据核验后写回 observation 事件。
 *
 * 计数放在数据仓库的 runtime/user-review.json（跟 runtime/distill.json 一样是本机运行计数）：
 * { day, count, lastTurn, at }。lastTurn 记的是上次整理时的用户回合数，防止重启后重复整理同一段对话。
 */
import { readJson, writeJsonAtomic } from '../store.js'
import { layoutPaths } from '../layout.js'
import {
  autoReviewGate,
  buildUserReviewPrompt,
  nextReviewCounter,
  parseUserReview,
  reviewBatch,
  USER_REVIEW,
  userReviewConfig,
} from '../userReview.js'
import { planObservationCleanup } from '../observationCleanup.js'
import { complete, pickModel } from './consolidate.js'
import { createUsageLedger } from './usageLedger.js'

export function createUserReview(ctx, { cfg, dataDir, refresh, record, log, ledger = createUsageLedger({ cfg, dataDir, log }) }) {
  const counterFile = layoutPaths(dataDir).userReview
  const lifecycle = new AbortController()
  let timer = null
  let busy = false
  /** 最近一次触发整理的会话：优先用它的模型，别依赖可能没配好的默认模型。 */
  let lastAgent = null
  // 还没有 user-review.json 时的内存游标：第一次 onTurnEnd 只记下当前回合数，不翻旧账；
  // 不能每次都取当前回合数，否则永远不会"比上次多聊了几轮"。
  let fallbackLastTurn = null
  let fallbackLastId = null
  let failureReason = ''

  const options = () => userReviewConfig(cfg.userReview)
  const turnsOf = (snapshot) => Number(snapshot?.state?.stats?.userTurns) || 0

  function clearTimer() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  function readCounter(turns, events, initialize = true) {
    const raw = readJson(counterFile, null)
    if (raw && typeof raw === 'object') {
      const lastTurn = Number(raw.lastTurn)
      if (!Number.isFinite(lastTurn)) return { ...raw, lastTurn: turns }
      // journal 被清空/重放后，旧游标会被裁掉
      return lastTurn > turns ? { lastTurn: 0 } : raw
    }
    if (initialize && (fallbackLastTurn === null || turns < fallbackLastTurn)) {
      fallbackLastTurn = turns
      fallbackLastId = events?.findLast(e => e.kind === 'message' && e.role === 'user')?.id ?? null
    }
    return { day: null, count: 0, lastTurn: fallbackLastTurn ?? turns, lastId: fallbackLastId, at: null }
  }

  function pendingBatch(snapshot, counter, current) {
    const turns = Math.max(0, turnsOf(snapshot) - counter.lastTurn)
    return reviewBatch(snapshot.scan?.events, current, { turns: turns + (counter.extraTurns || 0), id: counter.lastId,
      at: counter.span ? null : counter.at, done: counter.done })
  }

  function status() {
    const snapshot = refresh()
    const current = options()
    const turns = turnsOf(snapshot)
    const counter = readCounter(turns, snapshot.scan?.events, false)
    const { pending, oldestAt } = pendingBatch(snapshot, counter, current)
    const lastAt = counter.at && Number.isFinite(Date.parse(counter.at)) ? new Date(counter.at).toISOString() : null
    let reason
    if (busy) reason = '正在整理'
    else if (!current.enabled) reason = '自动整理已关闭'
    else if (!pending) reason = '没有新的有效用户消息'
    else if (!current.everyTurns && !current.idleMinutes) reason = '未启用自动触发'
    else {
      try { ledger.check('userReview') } catch (error) {
        reason = error.code === 'BUDGET_BLOCKED' ? error.message : '预算不可用'
      }
      reason ||= failureReason || (timer ? '等待空闲' : current.idleMinutes && pending < USER_REVIEW.idleMinUsers
        ? `空闲整理至少需要 ${USER_REVIEW.idleMinUsers} 条新消息` : '等待回合结束或轮次门槛')
    }
    return { pending, reason, lastAt, oldestAt }
  }

  /** 整理后顺手清掉重复 / 过期的低置信度观察；每次删除都写成 observation-drop 事件。 */
  function pruneObservations(state, current) {
    let plan
    try {
      plan = planObservationCleanup(state, Date.now(), {
        enabled: current.pruneEnabled,
        staleDays: current.pruneStaleDays,
        maxPerRun: current.pruneMaxPerRun,
      })
    } catch (error) {
      log.warn?.(`[personality] 观察清理计划失败：${error.message}`)
      return []
    }
    const dropped = []
    for (const drop of plan.drops) {
      try {
        record({
          kind: 'observation-drop',
          key: drop.key,
          why: drop.reason === 'duplicate'
            ? `自动去重：与「${drop.mergedInto}」重复`
            : `自动清理：${current.pruneStaleDays} 天没有新原话支持`,
        })
        dropped.push(drop)
      } catch (error) {
        log.warn?.(`[personality] 自动清理观察失败（${drop.key}）：${error.message}`)
      }
    }
    return dropped
  }

  function armIdle() {
    if (lifecycle.signal.aborted) return
    clearTimer()
    const current = options()
    if (!current.enabled || !(current.idleMinutes > 0)) return
    timer = setTimeout(() => {
      timer = null
      try {
        // 空闲计时到点时如果最新一条还是用户消息（回复还没落、或正在回复），说明这轮还没结束：
        // 不插队调模型，等 next turn end 重新计时。
        const snapshot = refresh()
        const events = Array.isArray(snapshot?.scan?.events) ? snapshot.scan.events : []
        let latest = null
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index]
          if (event?.kind === 'message' && (event.role === 'user' || event.role === 'assistant')) {
            latest = event
            break
          }
        }
        if (latest?.role === 'user') return
      } catch {
        // 读不到状态就按原计划尝试；run 里还会再刷新一次并兜底
      }
      void run({ manual: false, trigger: 'idle' })
    }, current.idleMinutes * 60_000)
    timer.unref?.()
  }

  function onTurnEnd(agent) {
    if (lifecycle.signal.aborted) return
    try {
      if (agent) lastAgent = agent
      const current = options()
      if (!current.enabled) return
      const snapshot = refresh()
      const turns = turnsOf(snapshot)
      const counter = readCounter(turns, snapshot.scan?.events)
      const gate = autoReviewGate({ lastTurn: counter.lastTurn }, { userTurns: turns, nowMs: Date.now(), options: current })
      if (!gate.ok) return
      if (current.everyTurns > 0 && gate.sinceTurns >= current.everyTurns) {
        void run({ manual: false, trigger: 'turns' })
        return
      }
      if (current.idleMinutes > 0 && pendingBatch(snapshot, counter, current).pending >= USER_REVIEW.idleMinUsers) armIdle()
    } catch (error) {
      log.warn?.(`[personality] 用户模型整理计时失败：${error.message}`)
    }
  }

  async function run({ manual = false, trigger = 'manual', agent } = {}) {
    const isActive = () => !lifecycle.signal.aborted && cfg.enabled !== false && (manual || (cfg.background?.enabled !== false && cfg.userReview?.enabled !== false))
    const cancelled = { ok: false, code: 'cancelled', silent: !manual, reason: '观察整理已取消' }
    if (lifecycle.signal.aborted) return cancelled
    if (busy) return { ok: false, code: 'busy', reason: '正在整理中，请稍后再试。' }
    if (!manual) clearTimer()
    if (agent) lastAgent = agent

    const now = Date.now()
    const current = options()
    const snapshot = refresh()
    const turns = turnsOf(snapshot)
    const counter = readCounter(turns, snapshot.scan?.events)

    if (!manual) {
      // 旧计数含手动整理，只沿用对话游标；每日请求由账本统一限制。
      const gate = autoReviewGate({ lastTurn: counter.lastTurn }, { userTurns: turns, nowMs: now, options: current })
      if (!gate.ok) return { ok: false, code: gate.reason, silent: true }
    }

    const pending = pendingBatch(snapshot, counter, current)
    const batch = manual ? reviewBatch(snapshot.scan?.events, current) : pending
    if (!manual && trigger === 'idle' && batch.pending < USER_REVIEW.idleMinUsers) {
      return { ok: false, code: 'insufficient-messages', silent: true }
    }
    let cleared = pruneObservations(snapshot.state, current)
    const summarize = (result) => {
      if (!cleared.length) return { ...result, pruned: 0 }
      return {
        ...result,
        pruned: cleared.length,
        message: `${String(result.message ?? '').replace(/。$/, '')}；顺便清理 ${cleared.length} 条过时或重复观察。`,
      }
    }

    if (!batch.pending) {
      return summarize({ ok: true, added: 0, promoted: 0, skipped: 0, message: '最近没有用户发言，没整理。', trigger })
    }

    const target = pickModel(ctx, lastAgent)
    if (!target) {
      failureReason = '没有可用的模型'
      const reason = '没有可用的模型（或还没选默认模型）'
      log.warn?.(`[personality] 用户模型整理跳过：${reason}`)
      return summarize({ ok: false, code: 'no-model', reason })
    }

    busy = true
    try {
      const state = cleared.length ? refresh().state : snapshot.state
      const prompt = buildUserReviewPrompt({ state, batch, nowMs: now, options: current })
      if (!prompt) return summarize({ ok: true, added: 0, promoted: 0, skipped: 0, message: '最近没有用户发言，没整理。', trigger })

      let raw
      let startedAt
      if (!isActive()) return cancelled
      try {
        raw = await complete(target, {
          system: prompt.system,
          user: prompt.user,
          maxTokens: 500,
          temperature: 0,
          purpose: 'personality-user-review',
          ledger, task: 'userReview', manual,
          signal: lifecycle.signal, isActive, onStarted: ms => { startedAt = ms },
        })
      } catch (error) {
        if (!isActive()) return cancelled
        if (error.code === 'BUDGET_BLOCKED') return summarize({ ok: false, code: 'budget', reason: error.message, silent: !manual })
        failureReason = '上次模型调用失败'
        log.warn?.(`[personality] 用户模型整理失败（没写任何东西）：${error.message}`)
        return summarize({ ok: false, code: 'model-error', reason: `模型调用失败：${error.message}` })
      }

      if (!isActive()) return cancelled
      failureReason = ''
      const { writes, skipped } = parseUserReview(raw, {
        window: prompt.window,
        state: refresh().state,
        options: current,
        source: manual ? 'manual' : 'auto',
      })
      if (skipped.some(item => item.reason === 'invalid-json')) {
        failureReason = '上次整理结果格式无效，未推进进度'
        return summarize({ ok: false, code: 'invalid-json', reason: failureReason })
      }
      let added = 0
      let promoted = 0
      for (const write of writes) {
        const isPromoted = Boolean(write.promoted)
        const draft = {
          kind: 'observation',
          key: write.key,
          value: write.value,
          evidence: write.evidence,
          confidence: write.confidence,
          why: write.why,
        }
        record(draft)
        if (!added && !promoted && startedAt != null) ledger.markEffective?.('userReview', startedAt)
        if (isPromoted) promoted += 1
        else added += 1
      }
      const remaining = current.pruneMaxPerRun - cleared.length
      if (writes.length && remaining > 0) {
        cleared = cleared.concat(pruneObservations(refresh().state, { ...current, pruneMaxPerRun: remaining }))
      }

      const progress = pending.progress(prompt.window)
      try {
        writeJsonAtomic(counterFile, {
          ...nextReviewCounter(counter, { userTurns: Math.max(0, turns - progress.rest), nowMs: now }),
          lastId: progress.lastId, done: progress.done, span: progress.span, extraTurns: progress.span - progress.rest,
        })
        fallbackLastTurn = null
        fallbackLastId = null
      } catch (error) {
        log.warn?.(`[personality] 用户模型整理计数写入失败：${error.message}`)
      }

      let message = '整理完：这次没有值得新增的观察。'
      if (added || promoted) {
        const parts = []
        if (added) parts.push(`新增 ${added} 条观察`)
        if (promoted) parts.push(`把 ${promoted} 条旧观察升级为较确定`)
        message = `整理完：${parts.join('，')}。`
      }
      if (cleared.length) message = `${message.replace(/。$/, '')}；顺便清理 ${cleared.length} 条过时或重复观察。`
      log.info?.(
        `[personality] 用户模型整理完成（${trigger}）：新增 ${added}，升级 ${promoted}，跳过 ${skipped.length}，清理 ${cleared.length}`,
      )
      return { ok: true, added, promoted, skipped: skipped.length, message, trigger, pruned: cleared.length }
    } catch (error) {
      log.warn?.(`[personality] 用户模型整理异常（没写任何东西）：${error.message}`)
      return summarize({ ok: false, code: 'error', reason: error.message })
    } finally {
      busy = false
    }
  }

  return { run, onTurnEnd, armIdle, status, cancelIdle: clearTimer, dispose() { lifecycle.abort(); clearTimer() } }
}
