/**
 * 用户模型的后台整理：从最近对话里挑出「长期成立、有用户原话」的观察。
 *
 * 这里只放纯逻辑（选窗口、组 prompt、解析并核验模型输出、自动运行的门槛）；
 * 调模型、计时、写 journal 在 wire/userReview.js。
 *
 * 关键约束：
 * - 模型只负责「提议」，evidence 必须逐字出现在最近的用户消息里，写不进去就丢；
 * - 第一次抽到是低置信度（默认 0.45），同一个 key 换一条原话再次被抽到才升到 0.7；
 * - 已经是 0.5 以上的观察（尤其人工整理的）不再自动改；
 * - 每条都走普通 observation 事件，随后台/手动整理保留来源 why。
 */
import { normalizeObservationKey, observationList, isConfidentObservation, OBSERVATION } from './observations.js'
import { hasSensitive } from './remind.js'
import { dayKey } from './distill.js'

export const USER_REVIEW = Object.freeze({
  enabled: true,
  everyTurns: 20,
  idleMinutes: 10,
  maxPerRun: 3,
  maxPerDay: 2,
  recentMessages: 16,
  confidence: 0.45,
  promotedConfidence: 0.7,
  maxValueChars: 120,
  maxEvidenceChars: 200,
  messageMaxChars: 800,
  existingMax: 30,
  /** 整理后顺手清理重复 / 过期低置信度观察 */
  pruneEnabled: true,
  /** 低置信度观察多久没有新原话支持就清掉；0 表示不按时间清 */
  pruneStaleDays: 60,
  /** 每次最多清几条 */
  pruneMaxPerRun: 3,
})

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** 把配置里的 userReview 段补全并做范围收敛；未知/脏值回落到安全默认。 */
export function userReviewConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: input.enabled !== false,
    everyTurns: boundedInt(input.everyTurns, USER_REVIEW.everyTurns, 0, 500),
    idleMinutes: boundedInt(input.idleMinutes, USER_REVIEW.idleMinutes, 0, 1440),
    maxPerRun: boundedInt(input.maxPerRun, USER_REVIEW.maxPerRun, 1, 10),
    maxPerDay: boundedInt(input.maxPerDay, USER_REVIEW.maxPerDay, 1, 50),
    recentMessages: boundedInt(input.recentMessages, USER_REVIEW.recentMessages, 2, 60),
    confidence: USER_REVIEW.confidence,
    promotedConfidence: USER_REVIEW.promotedConfidence,
    maxValueChars: USER_REVIEW.maxValueChars,
    maxEvidenceChars: USER_REVIEW.maxEvidenceChars,
    messageMaxChars: boundedInt(input.messageMaxChars, USER_REVIEW.messageMaxChars, 100, 4000),
    existingMax: USER_REVIEW.existingMax,
    pruneEnabled: input.pruneEnabled !== false,
    pruneStaleDays: boundedInt(input.pruneStaleDays, USER_REVIEW.pruneStaleDays, 0, 3650),
    pruneMaxPerRun: boundedInt(input.pruneMaxPerRun, USER_REVIEW.pruneMaxPerRun, 1, 10),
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

function clipValue(value, max) {
  return clip(value, max)
}

/** 最近若干条可读对话（只挑 user/assistant 的正常消息，过滤敏感占位）。 */
export function selectReviewWindow(events, options = {}) {
  const cfg = userReviewConfig(options)
  const list = []
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind !== 'message') continue
    if (event.role !== 'user' && event.role !== 'assistant') continue
    const text = String(event.text ?? '')
    if (!text.trim() || text.trim().startsWith('[已过滤')) continue
    list.push({ id: event.id, role: event.role, text, at: event.at, session: event.session ?? null })
  }
  return list.slice(-Math.max(1, cfg.recentMessages))
}

/** evidence 只认用户自己说过的原话（空白差异不算差异），助手转述不算。 */
export function findEvidenceMessage(evidence, window) {
  const needle = squash(evidence)
  if (!needle) return null
  for (const message of Array.isArray(window) ? window : []) {
    if (message?.role !== 'user') continue
    if (squash(message.text).includes(needle)) return message
  }
  return null
}

export function buildUserReviewPrompt({ state, events = [], nowMs = Date.now(), options = {} } = {}) {
  const cfg = userReviewConfig(options)
  const window = selectReviewWindow(events, cfg)
  if (!window.some((message) => message.role === 'user')) return null

  const existing = observationList(state).slice(0, cfg.existingMax)
  const existingText = existing.length
    ? existing.map((item) => `- ${item.key}：${item.value}（置信度 ${Math.round((item.confidence ?? 0) * 100)}%）`).join('\n')
    : '（还没有观察）'
  const transcript = window
    .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${clip(message.text, cfg.messageMaxChars)}`)
    .join('\n')

  const system = [
    '你是用户模型整理助手。你的任务是从下面的对话里，挑出关于用户本人、长期成立的观察。',
    '',
    '只允许记录这些类型：稳定的偏好（喜欢/不喜欢什么）、习惯、沟通方式、边界、长期作息。',
    '不要记录：一次性的事、当下的情绪、具体项目里的技术细节、对助手的要求、猜测出来的性格、敏感信息（密钥、密码、证件、私钥等）。',
    '每条观察的 key 是稳定的短标签（如「作息」「称呼」「回复长度」），不超过 40 字。',
    'value 是一句不超过 120 字的事实描述，不要写成整段叙事。',
    'evidence 必须是上面「用户」消息里逐字出现的一段原话（至少 4 个字），不能改写、不能拼接不同消息、不能用助手的转述。',
    '',
    '已有的观察如果已经比较确定（置信度 ≥ 50%），不要再提；如果还不太确定（低于 50%），且这次有新的、不重复的用户原话再次支持它，可以用同一个 key 再提一次，让它升级。',
    '一次最多提 3 条；没有值得记的就返回空数组。宁缺毋滥。',
    '',
    '只输出一个 JSON 对象，不要解释、不要 Markdown 代码围栏，格式严格如下：',
    '{"observations":[{"key":"作息","value":"通常下午才起床","evidence":"用户说的至少四个字原话"}]}',
    '没有可记的就输出：{"observations":[]}',
  ].join('\n')

  const user = [
    `【已有观察】（今天：${new Date(nowMs).toISOString().slice(0, 10)}）`,
    existingText,
    '',
    '【最近对话】',
    transcript,
    '',
    '【任务】请按系统说明，只输出 JSON。',
  ].join('\n')

  return { system, user, window }
}

export function parseJsonObject(text) {
  let raw = String(text ?? '').trim()
  if (!raw) return null
  raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '')
  let candidate = raw
  if (!candidate.startsWith('{')) {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    candidate = candidate.slice(start, end + 1)
  }
  try {
    const parsed = JSON.parse(candidate)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 解析模型的提议并逐条核验。
 * @returns {{ writes: Array<object>, skipped: Array<{reason: string, key?: string}> }}
 */
export function parseUserReview(text, { window = [], state = {}, options = {}, source = 'auto' } = {}) {
  const cfg = userReviewConfig(options)
  const writes = []
  const skipped = []
  const parsed = parseJsonObject(text)
  if (!parsed) {
    skipped.push({ reason: 'invalid-json' })
    return { writes, skipped }
  }
  if (!Array.isArray(parsed.observations)) {
    skipped.push({ reason: 'invalid-json' })
    return { writes, skipped }
  }

  const existing = state?.observations && typeof state.observations === 'object' ? state.observations : {}
  const seen = new Set()
  const why = source === 'manual' ? 'manual-review' : 'auto-review'

  for (const item of parsed.observations) {
    if (writes.length >= cfg.maxPerRun) {
      skipped.push({ reason: 'limit' })
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped.push({ reason: 'invalid-item' })
      continue
    }

    const key = normalizeObservationKey(item.key)
    if (!key || /[\u0000-\u001f]/.test(key)) {
      skipped.push({ reason: 'invalid-key' })
      continue
    }
    const value = clipValue(item.value, cfg.maxValueChars)
    if (value.length < 2 || /[\u0000-\u001f]/.test(value)) {
      skipped.push({ reason: 'invalid-value', key })
      continue
    }
    const evidence = String(item.evidence ?? '').replace(/\s+/g, ' ').trim()
    if (evidence.length < OBSERVATION.minEvidenceChars) {
      skipped.push({ reason: 'evidence-too-short', key })
      continue
    }
    if (!findEvidenceMessage(evidence, window)) {
      skipped.push({ reason: 'evidence-not-found', key })
      continue
    }
    if (hasSensitive(key) || hasSensitive(value) || hasSensitive(evidence)) {
      skipped.push({ reason: 'sensitive', key })
      continue
    }
    if (seen.has(key)) {
      skipped.push({ reason: 'duplicate', key })
      continue
    }

    const prev = existing[key]
    if (prev && isConfidentObservation(prev)) {
      skipped.push({ reason: 'already-confident', key })
      continue
    }
    if (prev?.evidence) {
      const oldEvidence = squash(prev.evidence)
      const newEvidence = squash(evidence)
      if (oldEvidence && (oldEvidence.includes(newEvidence) || newEvidence.includes(oldEvidence))) {
        skipped.push({ reason: 'same-evidence', key })
        continue
      }
    }

    const promoted = Boolean(prev)
    writes.push({
      key,
      value,
      evidence: evidence.slice(0, cfg.maxEvidenceChars),
      confidence: promoted ? Math.max(cfg.promotedConfidence, prev?.confidence ?? 0) : cfg.confidence,
      why,
      ...(promoted ? { promoted: true } : {}),
    })
    seen.add(key)
  }

  return { writes, skipped }
}

/**
 * 自动整理的门槛：开关、每日上限、必须自上次整理后有过新的用户回合。
 * `counter.lastTurn` 由 wire 层初始化为当时的 userTurns；缺失时先不跑，避免第一次启动就翻旧账。
 */
export function autoReviewGate(counter, { userTurns = 0, nowMs = Date.now(), options = {} } = {}) {
  const cfg = userReviewConfig(options)
  if (!cfg.enabled) return { ok: false, reason: 'disabled' }
  const today = dayKey(nowMs)
  const count = counter?.day === today ? Math.max(0, Number(counter.count) || 0) : 0
  if (count >= cfg.maxPerDay) return { ok: false, reason: 'daily-limit', count }
  const lastTurn = Number(counter?.lastTurn)
  if (!Number.isFinite(lastTurn)) return { ok: false, reason: 'uninitialized', count }
  const turns = Number(userTurns) || 0
  if (turns <= lastTurn) return { ok: false, reason: 'no-new-dialogue', count }
  return { ok: true, count, sinceTurns: turns - lastTurn }
}

/** 记录一次整理：counted 为真才让当天计数 +1（默认），无论是否计数都把游标推到当前用户回合数。 */
export function nextReviewCounter(counter, { userTurns = 0, nowMs = Date.now(), counted = true } = {}) {
  const today = dayKey(nowMs)
  const count = counter?.day === today ? Math.max(0, Number(counter.count) || 0) : 0
  return {
    day: today,
    count: counted ? count + 1 : count,
    lastTurn: Number(userTurns) || 0,
    at: new Date(nowMs).toISOString(),
  }
}
