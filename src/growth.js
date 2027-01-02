/**
 * 性格的日常慢成长（growth）：从最近对话里找出「长期成立的倾向」的原话证据，
 * 每根轴每次最多推动一条 ±0.03、一次最多六条，还要过 traits.js 的成长护栏（轮次/天数/日上限/pin）。
 *
 * 这里只放纯逻辑：选窗口、组 prompt、解析并核验模型输出；
 * 调模型、计时、写 journal 在 wire/growthReview.js。
 *
 * 和「突变（shift）」分工：
 * - growth 是日常磨出来的，慢、小、自动；后台整理负责提，护栏负责挡。
 * - shift 是某件事真的改变了什么，大、稀有、由对话里的模型显式调工具。
 */
import { AXES, AXIS_LABELS, GROWTH, checkGrowth, growthGate, isAxis } from './traits.js'
import { hasSensitive } from './remind.js'
import { dayKey } from './distill.js'
import { findEvidenceMessage, parseJsonObject } from './userReview.js'

export const GROWTH_REVIEW = Object.freeze({
  enabled: true,
  /** 距上次整理又聊了这么多轮就整理一次 */
  everyTurns: 40,
  /** 对话安静这么久后整理一次 */
  idleMinutes: 60,
  /** 一次最多提几条（每根轴最多一条，默认六根轴都能各提一条） */
  maxPerRun: 6,
  /** 一天最多自动整理几次 */
  maxPerDay: 1,
  /** 喂给模型的用户消息条数上限（窗口内超出时均匀抽样） */
  recentMessages: 60,
  /** 只看最近这么多天的用户消息 */
  maxAgeDays: 7,
  /** 每条消息截断字数 */
  messageMaxChars: 200,
  /** 证据至少这么长（防止一句「嗯」当证据） */
  minEvidenceChars: 4,
  /** 证据最多存这么长 */
  maxEvidenceChars: 200,
})

/** 提示词里最多回显多少条已用过的原话，避免模型反复提同一句。 */
const USED_EVIDENCE_SHOWN = 20

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** 把配置里的 growthReview 段补全并做范围收敛；未知/脏值回落到安全默认。 */
export function growthReviewConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: input.enabled !== false,
    everyTurns: boundedInt(input.everyTurns, GROWTH_REVIEW.everyTurns, 0, 500),
    idleMinutes: boundedInt(input.idleMinutes, GROWTH_REVIEW.idleMinutes, 0, 1440),
    maxPerRun: boundedInt(input.maxPerRun, GROWTH_REVIEW.maxPerRun, 1, AXES.length),
    maxPerDay: boundedInt(input.maxPerDay, GROWTH_REVIEW.maxPerDay, 0, 10),
    recentMessages: boundedInt(input.recentMessages, GROWTH_REVIEW.recentMessages, 2, 200),
    maxAgeDays: boundedInt(input.maxAgeDays, GROWTH_REVIEW.maxAgeDays, 1, 60),
    messageMaxChars: boundedInt(input.messageMaxChars, GROWTH_REVIEW.messageMaxChars, 100, 4000),
    minEvidenceChars: GROWTH_REVIEW.minEvidenceChars,
    maxEvidenceChars: GROWTH_REVIEW.maxEvidenceChars,
  }
}

function squash(text) {
  return String(text ?? '').replace(/\s+/g, '')
}

function clip(text, max) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!max || raw.length <= max) return raw
  return max > 1 ? raw.slice(0, max - 1) + '…' : raw.slice(0, max)
}

/** 一条 growth 事件的证据原文（兼容字符串与 [{quote}] 两种旧/新写法）。 */
export function growthEvidenceText(event) {
  const evidence = event?.evidence
  if (typeof evidence === 'string') return evidence.trim()
  if (!Array.isArray(evidence)) return ''
  for (const item of evidence) {
    if (typeof item === 'string' && item.trim()) return item.trim()
    if (item && typeof item === 'object') {
      const text = item.quote ?? item.evidence ?? item.text
      if (typeof text === 'string' && text.trim()) return text.trim()
    }
  }
  return ''
}

/** 已有成长事件用过的证据（归一化空白）；同一句原话全局只算一次，避免被反复拿来推动任何一根轴。 */
export function usedGrowthEvidence(events = []) {
  const used = new Set()
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind !== 'growth') continue
    const text = squash(growthEvidenceText(event))
    if (text) used.add(text)
  }
  return used
}

/** 最近用过的成长证据（按时间从新到旧），给提示词用来避开重复引用。 */
export function recentGrowthEvidence(events = [], limit = USED_EVIDENCE_SHOWN) {
  const rows = []
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind !== 'growth') continue
    const quote = growthEvidenceText(event)
    if (!quote) continue
    const at = Date.parse(event.at)
    rows.push({ quote, axis: event.axis, at: Number.isFinite(at) ? at : 0 })
  }
  rows.sort((a, b) => b.at - a.at)
  return rows.slice(0, Math.max(1, Number(limit) || USED_EVIDENCE_SHOWN))
}

/** 本地今天这根轴已经累计成长了多少（绝对值）。 */
export function growthTodayTotal(events = [], axis, nowMs = Date.now()) {
  const today = dayKey(nowMs)
  let total = 0
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind !== 'growth' || event.axis !== axis) continue
    const at = Date.parse(event.at)
    if (!Number.isFinite(at) || dayKey(at) !== today) continue
    total += Math.abs(Number(event.delta) || 0)
  }
  return total
}

/** 今天每根轴已经累计成长了多少，给解析器批量校验用。 */
export function growthTodayTotals(events = [], nowMs = Date.now()) {
  const totals = {}
  for (const axis of AXES) totals[axis] = growthTodayTotal(events, axis, nowMs)
  return totals
}

function formatStamp(at) {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 成长整理的证据窗口：最近 maxAgeDays 天的用户消息，最多 recentMessages 条。
 * 条数超出时在整段时间里均匀抽样（保留最早和最晚），避免窗口被最近一小串技术对话占满。
 * @returns {Array<{id:string, role:'user', text:string, at:string, session:string|null}>}
 */
export function selectGrowthWindow(events = [], { nowMs = Date.now(), options = {}, fresh } = {}) {
  const cfg = growthReviewConfig(options)
  const cutoff = nowMs - cfg.maxAgeDays * 86400000
  const users = []
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind !== 'message' || event.role !== 'user') continue
    const text = String(event.text ?? '')
    if (!text.trim() || text.trim().startsWith('[已过滤') || hasSensitive(text)) continue
    const at = Date.parse(event.at)
    if (!Number.isFinite(at) || at > nowMs || at < cutoff) continue
    users.push({ id: event.id, role: 'user', text, at: event.at, session: event.session ?? null })
  }
  const limit = cfg.recentMessages
  if (fresh?.size) {
    const unique = new Map()
    const used = usedGrowthEvidence(events)
    for (const message of users) {
      const quote = squash(clip(message.text.trim(), cfg.messageMaxChars))
      if (!used.has(quote)) unique.set(quote, message)
    }
    const pool = users.filter(m => unique.get(squash(clip(m.text.trim(), cfg.messageMaxChars))) === m)
    const recent = pool.filter(m => fresh.has(squash(clip(m.text.trim(), cfg.messageMaxChars))))
    const chosen = new Set(recent.slice(-Math.min(limit, Math.max(5, Math.floor(limit / 3)))))
    const preference = pool.filter(m => !chosen.has(m) && /希望|习惯|喜欢|总是|以后|别再|直接|严谨|主动|温柔|简短|详细|prefer|always/i.test(m.text))
    for (const m of preference.slice(-Math.max(1, Math.floor(limit / 6)))) if (chosen.size < limit) chosen.add(m)
    const history = pool.filter(m => !chosen.has(m))
    const count = Math.min(limit - chosen.size, history.length)
    for (let i = 0; i < count; i++) chosen.add(history[Math.floor(i * (history.length - 1) / Math.max(1, count - 1))])
    return pool.filter(m => chosen.has(m))
  }
  if (users.length <= limit) return users
  const picked = []
  for (let index = 0; index < limit; index += 1) {
    const at = limit === 1 ? users.length - 1 : Math.floor(index * (users.length - 1) / (limit - 1))
    picked.push(users[at])
  }
  return picked
}

// 只用新增消息判断是否值得自动发起请求；真正整理仍保留跨天的完整抽样窗口。
export function growthReadiness(state, events, counter, options, nowMs = Date.now()) {
  const gate = growthGate(state)
  const since = Math.max(0, (state.stats?.userTurns ?? 0) - counter.lastTurn)
  const cursor = Date.parse(counter.at ?? counter.baselineAt)
  const fresh = new Map()
  let seen = 0
  for (let i = events.length - 1; i >= 0 && seen < since; i--) {
    const event = events[i]
    if (event.kind !== 'message' || event.role !== 'user') continue
    seen++
    const at = Date.parse(event.at)
    if (counter.lastMessageId && event.id === counter.lastMessageId) break
    // 事件时间精确到秒；同秒新消息按上次消息 ID 与轮次区分。
    if (!Number.isFinite(at) || at < Math.floor(cursor / 1000) * 1000 || at > nowMs || nowMs - at > options.maxAgeDays * 86400000) continue
    const text = String(event.text ?? '').trim()
    if (text.startsWith('[已过滤') || hasSensitive(text)) continue
    const quote = squash(clip(text, options.messageMaxChars))
    if (quote.length >= options.minEvidenceChars && !fresh.has(quote)) fresh.set(quote, at)
  }
  if (fresh.size) for (const quote of usedGrowthEvidence(events)) fresh.delete(quote)
  const pending = fresh.size
  const info = { pending, oldestAt: pending ? new Date([...fresh.values()].at(-1)).toISOString() : null }
  if (!options.enabled) return { ...info, code: 'disabled', reason: '自动成长已关闭' }
  if (!gate.ok) return { ...info, code: gate.code, reason: gate.message }
  const movable = AXES.filter(axis => !state.traits?.[axis]?.pinned)
  if (!movable.length) return { ...info, code: 'pinned', reason: '全部性格轴已锁定' }
  const min = Math.min(5, options.everyTurns || 5, options.recentMessages)
  if (pending < min) return { ...info, code: 'insufficient-evidence', reason: `新证据候选不足（${pending}/${min} 条）` }
  if (movable.every(axis => growthTodayTotal(events, axis, nowMs) >= GROWTH.maxDaily - 1e-9)) {
    return { ...info, code: 'daily-cap', reason: '未锁定的轴均已达到今日成长上限' }
  }
  return { ...info, since, fresh }
}

export function buildGrowthReviewPrompt({ state, events = [], nowMs = Date.now(), options = {}, fresh } = {}) {
  const cfg = growthReviewConfig(options)
  const window = selectGrowthWindow(events, { nowMs, options: cfg, fresh })
  if (!window.length) return null

  const todayTotals = growthTodayTotals(events, nowMs)
  const traits = AXES.map((axis) => {
    const slot = state?.traits?.[axis] ?? { v: 0.5, n: 0, pinned: false }
    const value = Number.isFinite(slot.v) ? Number(slot.v).toFixed(2) : '0.50'
    const grew = Number(slot.n) || 0
    const moved = Math.abs(Number(todayTotals[axis]) || 0)
    return `${AXIS_LABELS[axis]}(${axis}) 当前 ${value}，已长过 ${grew} 次，今日已动 ${moved.toFixed(2)}${slot.pinned ? '（已锁定）' : ''}`
  }).join('；')
  const transcript = window
    .map((message) => `${formatStamp(message.at)} 用户：${clip(message.text, cfg.messageMaxChars)}`)
    .join('\n')
  const used = recentGrowthEvidence(events, USED_EVIDENCE_SHOWN)
  const usedLines = used.length
    ? used.map((item) => `- ${AXIS_LABELS[item.axis] ?? item.axis}：${item.quote}`).join('\n')
    : '（还没有）'
  const maxPerRun = Math.min(cfg.maxPerRun, AXES.length)

  const system = [
    '你是「格」的性格整理助手。你的任务是从下面的对话里判断：有没有哪根性格轴，被用户长期相处中的反馈或他一再表现出的偏好印证了。',
    '',
    `六根轴：${AXES.map((axis) => `${AXIS_LABELS[axis]}(${axis})`).join('、')}。每根 0–1，0.5 是起点，越高越明显。`,
    '只记录长期倾向，不记录一次性情绪、当下请求或某个项目里的技术偏好。',
    `下面给的是最近 ${cfg.maxAgeDays} 天里最多 ${cfg.recentMessages} 条用户消息（超出时均匀抽样，按时间从旧到新），不只是刚才那几句；每根轴还标了当前值、已长过几次与今日已动多少。`,
    `逐根检查这六根轴：只有足够证据的轴才提，每根轴最多提 1 条、一次最多提 ${maxPerRun} 条；没有足够证据就跳过该轴，全部没有就返回空数组，宁缺毋滥。`,
    `标了“已锁定”的轴、以及今日已动达到 ${GROWTH.maxDaily} 的轴不要再提；已经长过的轴可以继续，但必须换一条新的原话。`,
    `单次变化量 |delta| 不超过 ${GROWTH.maxDelta}，涨为正、跌为负；不要提议把某轴推到 0 或 1。`,
    '只有用户的话和反馈能作为证据；助手自己的猜测不算。',
    'evidence 必须是上面「用户」消息里逐字出现的一段原话（至少 4 个字），不能改写、不能拼接不同消息、不能用助手的转述。',
    '之前用过的原话不能再作为证据；已用过的清单在用户消息末尾，必须换一条新的原话。',
    '',
    '只输出一个 JSON 对象，不要解释、不要 Markdown 代码围栏，格式严格如下：',
    '{"growth":[{"axis":"warmth","delta":0.02,"evidence":"用户说的至少四个字原话","gist":"一句话为什么这样变"},{"axis":"rigor","delta":0.02,"evidence":"另一条至少四个字的用户原话","gist":"为什么这样变"}]}',
    '没有就输出：{"growth":[]}',
  ].join('\n')

  const user = [
    `【当前性格】（今天：${new Date(nowMs).toISOString().slice(0, 10)}）`,
    traits,
    '',
    `【最近 ${cfg.maxAgeDays} 天的用户消息】（最多 ${cfg.recentMessages} 条，按时间从旧到新；超出时均匀抽样）`,
    transcript,
    '',
    '【已经用过的原话】（不能再用，必须引用另一条用户原话）',
    usedLines,
    '',
    '【任务】请按系统说明，只输出 JSON。',
  ].join('\n')

  return { system, user, window }
}

/**
 * 解析模型提议并逐条核验。
 * @returns {{ writes: Array<object>, skipped: Array<{reason: string, axis?: string}> }}
 */
export function parseGrowthReview(text, {
  window = [],
  state = {},
  options = {},
  nowMs = Date.now(),
  usedEvidence = new Set(),
  todayTotal = {},
} = {}) {
  const cfg = growthReviewConfig(options)
  const writes = []
  const skipped = []
  const parsed = parseJsonObject(text)
  let items = parsed?.growth ?? null
  if (!items) {
    // 模型偶尔会直接输出数组而不是约定的对象；兼容一下
    let raw = String(text ?? '').trim()
    raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '')
    const start = raw.indexOf('[')
    const end = raw.lastIndexOf(']')
    if (start >= 0 && end > start) {
      try {
        const list = JSON.parse(raw.slice(start, end + 1))
        if (Array.isArray(list)) items = list
      } catch {
        // 继续走 invalid-json
      }
    }
  }
  if (items && !Array.isArray(items) && typeof items === 'object') items = [items]
  if (!Array.isArray(items)) {
    skipped.push({ reason: 'invalid-json' })
    return { writes, skipped }
  }

  const used = usedEvidence instanceof Set ? usedEvidence : new Set(usedEvidence ?? [])
  const totals = { ...(todayTotal && typeof todayTotal === 'object' ? todayTotal : {}) }

  for (const item of items) {
    if (writes.length >= cfg.maxPerRun) {
      skipped.push({ reason: 'limit' })
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped.push({ reason: 'invalid-item' })
      continue
    }
    const axis = String(item.axis ?? '').trim()
    const delta = Number(item.delta)
    const evidence = String(item.evidence ?? '').replace(/\s+/g, ' ').trim()
    const gist = clip(item.gist, 120) || null
    if (!isAxis(axis)) {
      skipped.push({ reason: 'unknown-axis', axis })
      continue
    }
    if (writes.some((write) => write.axis === axis)) {
      skipped.push({ reason: 'duplicate-axis', axis })
      continue
    }
    if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > GROWTH.maxDelta + 1e-9) {
      skipped.push({ reason: 'bad-delta', axis })
      continue
    }
    if (evidence.length < cfg.minEvidenceChars) {
      skipped.push({ reason: 'evidence-too-short', axis })
      continue
    }
    const message = findEvidenceMessage(evidence, window)
    if (!message) {
      skipped.push({ reason: 'evidence-not-found', axis })
      continue
    }
    if (hasSensitive(evidence) || hasSensitive(gist ?? '')) {
      skipped.push({ reason: 'sensitive', axis })
      continue
    }
    const key = squash(evidence)
    if (used.has(key)) {
      skipped.push({ reason: 'evidence-reused', axis })
      continue
    }
    const total = Math.abs(Number(totals[axis]) || 0)
    const refs = [{
      sessionId: message.session ?? null,
      messageId: message.id ?? null,
      quote: evidence.slice(0, cfg.maxEvidenceChars),
    }]
    const verdict = checkGrowth(state, { axis, delta, evidence: refs, todayTotal: total }, { nowMs })
    if (!verdict.ok) {
      skipped.push({ reason: verdict.code, axis })
      continue
    }
    writes.push({
      axis,
      delta,
      evidence: evidence.slice(0, cfg.maxEvidenceChars),
      evidenceRefs: refs,
      estimated: verdict.applied,
      gist,
    })
    used.add(key)
    totals[axis] = total + Math.abs(delta)
  }

  return { writes, skipped }
}
