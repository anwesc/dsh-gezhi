/**
 * 性格成长整理的后台接线：按回合数 / 空闲计时触发，调当前模型，
 * 再做证据核验与护栏后写回 growth 事件。
 *
 * 计数放在 runtime/growth-review.json（和 user-review.json 一样是本机运行计数）：
 * { day, count, lastTurn, at }。
 */
import { readJson, writeJsonAtomic } from '../store.js'
import { layoutPaths } from '../layout.js'
import { nextReviewCounter } from '../userReview.js'
import {
  buildGrowthReviewPrompt,
  growthReadiness,
  growthReviewConfig,
  growthTodayTotals,
  parseGrowthReview,
  usedGrowthEvidence,
} from '../growth.js'
import { completeWithMeta, pickModel } from './consolidate.js'
import { createUsageLedger } from './usageLedger.js'

export function createGrowthReview(ctx, { cfg, dataDir, refresh, record, log, ledger = createUsageLedger({ cfg, dataDir, log }) }) {
  const counterFile = layoutPaths(dataDir).growthReview
  const lifecycle = new AbortController()
  let timer = null
  let busy = false
  /** 最近一次触发整理的会话：优先用它的模型，别依赖可能没配好的默认模型。 */
  let lastAgent = null

  const options = () => growthReviewConfig(cfg.growthReview)
  const turnsOf = (snapshot) => Number(snapshot?.state?.stats?.userTurns) || 0

  function clearTimer() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  let fallback = null
  const latestUserId = events => events?.findLast(event => event.kind === 'message' && event.role === 'user')?.id
  function readCounter(turns, initialize = false, events) {
    const raw = readJson(counterFile, null)
    if (Number.isSafeInteger(raw?.lastTurn) && raw.lastTurn >= 0 && raw.lastTurn <= turns) return raw
    if (fallback && fallback.lastTurn <= turns) return fallback
    const baseline = { lastTurn: turns, lastMessageId: latestUserId(events), baselineAt: new Date().toISOString(), at: null }
    if (initialize) {
      fallback = baseline
      try { writeJsonAtomic(counterFile, baseline) } catch (error) {
        log.warn?.(`[personality] 性格成长基线保存失败：${error.message}`)
      }
    }
    return baseline
  }

  function readiness(snapshot, counter, current) {
    const result = growthReadiness(snapshot.state, snapshot.scan?.events ?? [], counter, current)
    if (result.code) return result
    try { ledger.check('growthReview') } catch (error) {
      return { ...result, code: 'budget', reason: error.message }
    }
    return result
  }

  function status() {
    const snapshot = refresh()
    const current = options()
    const counter = readCounter(turnsOf(snapshot))
    const ready = readiness(snapshot, counter, current)
    const reason = busy ? '正在整理' : ready.reason ?? (timer ? '等待空闲' :
      current.everyTurns > 0 && ready.since < current.everyTurns ? `等待轮次（${ready.since}/${current.everyTurns}）` :
      !current.idleMinutes && !current.everyTurns ? '未启用自动触发条件' : '等待回合结束')
    return { pending: ready.pending, reason, lastAt: counter.lastReview?.at ?? counter.at ?? null, oldestAt: ready.oldestAt }
  }

  function armIdle() {
    if (lifecycle.signal.aborted) return
    clearTimer()
    const current = options()
    if (!current.enabled || !(current.idleMinutes > 0)) return
    timer = setTimeout(() => {
      timer = null
      try {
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
        // 最新一条还是用户消息：这轮还没收完，等下一次 turn end 重新计时
        if (latest?.role === 'user') return
      } catch {
        // 读不到状态就按原计划尝试；run 里还会再刷新一次并兜底
      }
      void run({ trigger: 'idle' })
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
      const counter = readCounter(turns, true, snapshot.scan?.events)
      const ready = readiness(snapshot, counter, current)
      if (ready.code) return
      if (current.everyTurns > 0 && ready.since >= current.everyTurns) {
        void run({ trigger: 'turns' })
        return
      }
      if (current.idleMinutes > 0) armIdle()
    } catch (error) {
      log.warn?.(`[personality] 性格成长计时失败：${error.message}`)
    }
  }

  async function run({ manual = false, trigger = 'manual', agent } = {}) {
    const isActive = () => !lifecycle.signal.aborted && cfg.enabled !== false && (manual || (cfg.background?.enabled !== false && cfg.growthReview?.enabled !== false))
    const cancelled = { ok: false, code: 'cancelled', reason: '成长整理已取消', silent: !manual }
    if (!isActive()) return cancelled
    if (busy) return { ok: false, code: 'busy', reason: '正在整理性格，请稍后再试。' }
    if (!manual) clearTimer()
    if (agent) lastAgent = agent

    const now = Date.now()
    const current = options()
    const snapshot = refresh()
    const turns = turnsOf(snapshot)
    const counter = readCounter(turns, !manual, snapshot.scan?.events)

    let fresh
    if (!manual) {
      const ready = readiness(snapshot, counter, current)
      fresh = ready.fresh
      if (ready.code) return { ok: false, code: ready.code, reason: ready.reason, silent: true }
    }

    const events = Array.isArray(snapshot?.scan?.events) ? snapshot.scan.events : []
    const lastMessageId = latestUserId(events)
    const prompt = buildGrowthReviewPrompt({ state: snapshot.state, events, nowMs: now, options: current, fresh })
    if (!prompt) return { ok: true, changed: 0, skipped: 0, message: '最近没有用户发言，没整理性格。', trigger }

    const target = pickModel(ctx, lastAgent)
    if (!target) {
      const reason = '没有可用的模型（或还没选默认模型）'
      log.warn?.(`[personality] 性格成长整理跳过：${reason}`)
      return { ok: false, code: 'no-model', reason }
    }

    busy = true
    try {
      let raw
      let meta = null
      let startedAt
      try {
        meta = await completeWithMeta(target, {
          system: prompt.system,
          user: prompt.user,
          maxTokens: 2400,
          temperature: 0,
          purpose: 'personality-growth',
          ledger, task: 'growthReview', manual,
          signal: lifecycle.signal, isActive, onStarted: ms => { startedAt = ms },
        })
        raw = meta.text
        if (!isActive()) return cancelled
      } catch (error) {
        if (!isActive()) return cancelled
        if (error.code === 'BUDGET_BLOCKED') return { ok: false, code: 'budget', reason: error.message, silent: !manual }
        log.warn?.(`[personality] 性格成长整理失败（没改任何东西）：${error.message}`)
        return { ok: false, code: 'model-error', reason: `模型调用失败：${error.message}` }
      }

      const latest = refresh()
      const liveEvents = latest.scan?.events ?? events
      const { writes, skipped } = parseGrowthReview(raw, {
        window: prompt.window,
        state: latest.state,
        options: current,
        nowMs: now,
        usedEvidence: usedGrowthEvidence(liveEvents),
        todayTotal: growthTodayTotals(liveEvents, now),
      })
      for (const write of writes) {
        record({
          kind: 'growth',
          axis: write.axis,
          delta: write.delta,
          evidence: write.evidenceRefs,
          gist: write.gist,
          why: 'auto-review',
        })
        if (write === writes[0] && startedAt != null) ledger.markEffective?.('growthReview', startedAt)
      }

      const lastReview = {
        at: new Date(now).toISOString(),
        trigger,
        windowMessages: prompt.window.length,
        windowDays: current.maxAgeDays,
        changed: writes.length,
        axes: writes.map((write) => ({ axis: write.axis, delta: write.delta })),
        skipped: skipped.map((item) => ({ reason: item.reason, ...(item.axis ? { axis: item.axis } : {}) })),
        rawChars: String(raw).length,
        reasoningChars: meta?.reasoningChars ?? 0,
        finish: meta?.finish ?? null,
        ...(skipped.some((item) => item.reason === 'invalid-json')
          ? { rawPreview: String(raw).replace(/\s+/g, ' ').trim().slice(0, 240) }
          : {}),
      }
      const keepCursor = manual || skipped.some(item => item.reason === 'invalid-json')
      try {
        writeJsonAtomic(counterFile, {
          // 旧计数仅反映有效成长，零写入也推进游标；请求额度已由账本扣除。
          ...nextReviewCounter(counter, { userTurns: keepCursor ? counter.lastTurn : turns, nowMs: now, counted: writes.length > 0 }),
          lastMessageId: keepCursor ? counter.lastMessageId : lastMessageId,
          ...(keepCursor ? { at: counter.at ?? null, baselineAt: counter.baselineAt } : {}),
          lastReview,
        })
      } catch (error) {
        log.warn?.(`[personality] 性格成长计数写入失败：${error.message}`)
      }

      const reasonSet = [...new Set(skipped.map((item) => item.reason).filter(Boolean))]
      const message = writes.length
        ? `性格整理完：${writes.map((write) => `${write.axis} ${write.delta > 0 ? '+' : ''}${write.delta}`).join('，')}。`
        : reasonSet.length
          ? `性格整理完：没有采纳任何提议（${reasonSet.join('、')}）。`
          : '性格整理完：这次没有足够证据，性格不变。'
      log.info?.(
        `[personality] 性格成长整理完成（${trigger}）：${writes.length ? writes.map((write) => `${write.axis}${write.delta > 0 ? '+' : ''}${write.delta}`).join('、') : '无变化'}，跳过 ${skipped.length}`,
      )
      return { ok: true, changed: writes.length, skipped: skipped.length, message, trigger, lastReview }
    } catch (error) {
      log.warn?.(`[personality] 性格成长整理异常（没改任何东西）：${error.message}`)
      return { ok: false, code: 'error', reason: error.message }
    } finally {
      busy = false
    }
  }

  return { run, onTurnEnd, armIdle, status, cancelIdle: clearTimer, dispose() { lifecycle.abort(); clearTimer() } }
}
