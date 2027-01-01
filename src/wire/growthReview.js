/**
 * 性格成长整理的后台接线：按回合数 / 空闲计时触发，调当前模型，
 * 再做证据核验与护栏后写回 growth 事件。
 *
 * 计数放在 runtime/growth-review.json（和 user-review.json 一样是本机运行计数）：
 * { day, count, lastTurn, at }。
 */
import { readJson, writeJsonAtomic } from '../store.js'
import { layoutPaths } from '../layout.js'
import { autoReviewGate, nextReviewCounter } from '../userReview.js'
import {
  buildGrowthReviewPrompt,
  growthReviewConfig,
  growthTodayTotals,
  parseGrowthReview,
  usedGrowthEvidence,
} from '../growth.js'
import { completeWithMeta, pickModel } from './consolidate.js'

export function createGrowthReview(ctx, { cfg, dataDir, refresh, record, log }) {
  const counterFile = layoutPaths(dataDir).growthReview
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

  function readCounter(turns) {
    const raw = readJson(counterFile, null)
    const current = options()
    // 没有计数文件（首次启用 / 升级 / 计数被删）：把游标视为「已经欠了一次整理」，
    // 让下一回合结束立刻整理一次；整理成功后写回真实回合数，之后才按轮次或空闲门槛走。
    const gap = Math.max(1, Number(current.everyTurns) || 0)
    if (raw && typeof raw === 'object') {
      const lastTurn = Number(raw.lastTurn)
      if (!Number.isFinite(lastTurn)) return { ...raw, lastTurn: turns - gap }
      return { ...raw, lastTurn: lastTurn > turns ? 0 : lastTurn }
    }
    return { day: null, count: 0, lastTurn: turns - gap, at: null }
  }

  function armIdle() {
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
    try {
      if (agent) lastAgent = agent
      const current = options()
      if (!current.enabled) return
      const snapshot = refresh()
      const turns = turnsOf(snapshot)
      const counter = readCounter(turns)
      const gate = autoReviewGate(counter, { userTurns: turns, nowMs: Date.now(), options: current })
      if (!gate.ok) return
      if (current.everyTurns > 0 && gate.sinceTurns >= current.everyTurns) {
        void run({ trigger: 'turns' })
        return
      }
      if (current.idleMinutes > 0) armIdle()
    } catch (error) {
      log.warn?.(`[personality] 性格成长计时失败：${error.message}`)
    }
  }

  async function run({ manual = false, trigger = 'manual', agent } = {}) {
    if (busy) return { ok: false, code: 'busy', reason: '正在整理性格，请稍后再试。' }
    clearTimer()
    if (agent) lastAgent = agent

    const now = Date.now()
    const current = options()
    const snapshot = refresh()
    const turns = turnsOf(snapshot)
    const counter = readCounter(turns)

    if (!manual) {
      const gate = autoReviewGate(counter, { userTurns: turns, nowMs: now, options: current })
      if (!gate.ok) return { ok: false, code: gate.reason, silent: true }
    }

    const events = Array.isArray(snapshot?.scan?.events) ? snapshot.scan.events : []
    const prompt = buildGrowthReviewPrompt({ state: snapshot.state, events, nowMs: now, options: current })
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
      try {
        meta = await completeWithMeta(target, {
          system: prompt.system,
          user: prompt.user,
          maxTokens: 2400,
          temperature: 0,
          purpose: 'personality-growth',
        })
        raw = meta.text
      } catch (error) {
        log.warn?.(`[personality] 性格成长整理失败（没改任何东西）：${error.message}`)
        return { ok: false, code: 'model-error', reason: `模型调用失败：${error.message}` }
      }

      const { writes, skipped } = parseGrowthReview(raw, {
        window: prompt.window,
        state: snapshot.state,
        options: current,
        nowMs: now,
        usedEvidence: usedGrowthEvidence(events),
        todayTotal: growthTodayTotals(events, now),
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
      try {
        writeJsonAtomic(counterFile, {
          // 只有真的写进了成长事件才占当天额度；零写入也推进回合游标，避免原地反复白跑。
          ...nextReviewCounter(counter, { userTurns: turns, nowMs: now, counted: writes.length > 0 }),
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

  return { run, onTurnEnd, armIdle, dispose: clearTimer }
}
