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
  idleMinutes: 30,
  maxPerRun: 3,
  maxPerDay: 2,
  recentMessages: 20,
  idleMinUsers: 5,
  reviewThreshold: 60,
  confidence: 0.45,
  promotedConfidence: 0.7,
  maxValueChars: 120,
  maxEvidenceChars: 200,
  messageMaxChars: 400,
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
    maxPerDay: boundedInt(input.maxPerDay, USER_REVIEW.maxPerDay, 0, 50),
    recentMessages: boundedInt(input.recentMessages, USER_REVIEW.recentMessages, 2, 60),
    confidence: USER_REVIEW.confidence,
    promotedConfidence: USER_REVIEW.promotedConfidence,
    maxValueChars: USER_REVIEW.maxValueChars,
    maxEvidenceChars: USER_REVIEW.maxEvidenceChars,
    messageMaxChars: boundedInt(input.messageMaxChars, USER_REVIEW.messageMaxChars, 100, 4000),
    existingMax: USER_REVIEW.existingMax,
    pruneEnabled: input.pruneEnabled !== false,
    pruneStaleDays: boundedInt(input.pruneStaleDays, USER_REVIEW.pruneStaleDays, 0, 3650),
    pruneMaxPerRun: boundedInt(input.pruneMaxPerRun, USER_REVIEW.pruneMaxPerRun, 1, USER_REVIEW.pruneMaxPerRun),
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

/** 只计用户消息；短指代回复可带前一条同会话的简短上下文，不挤占用户名额。 */
export function reviewBatch(events, options = {}, cursor = null) {
  const cfg = userReviewConfig(options)
  const list = Array.isArray(events) ? events : []
  const after = cursor?.id ? list.findLastIndex(e => e?.kind === 'message' && e.id === cursor.id) : -1
  // 旧游标没有消息 ID；按新增回合数限制回溯范围，过滤占位也算一个回合。
  const users = []
  const done = new Set(Array.isArray(cursor?.done) ? cursor.done : [])
  let remaining = after >= 0 ? Infinity : (cursor?.turns ?? Infinity)
  for (let i = list.length - 1; i > after && remaining > 0; --i) {
    const e = list[i]
    if (e?.kind !== 'message' || e.role !== 'user') continue
    --remaining
    if (cursor?.at && after < 0 && Date.parse(e.at) < Math.floor(Date.parse(cursor.at) / 1000) * 1000) break
    const text = String(e.text ?? '').trim()
    if (!text || text.startsWith('[已过滤')) continue
    users.push(i)
    if (!cursor && users.length === cfg.recentMessages) break
  }
  users.reverse()
  const queue = users.filter(i => !done.has(list[i].id))
  const limit = cfg.recentMessages
  const picked = new Set()
  if (cursor && queue.length > limit && limit > 1) {
    // 最新、最旧和高价值三路取样；缺额按最旧优先补足。只记录越过缺口的消息 ID。
    for (const i of queue.slice(-Math.floor(limit / 2))) picked.add(i)
    for (const i of queue.slice(0, Math.max(1, Math.floor(limit * 0.3)))) picked.add(i)
    for (let n = queue.length - 1; n >= 0 && picked.size < limit; n--) {
      const i = queue[n]
      if (/习惯|偏好|喜欢|以后|不要再|记住|约定|不是.+而是|纠正|请一直|always|prefer|never/i.test(list[i].text)) picked.add(i)
    }
  }
  for (const i of queue) {
    if (picked.size >= limit) break
    picked.add(i)
  }
  const selected = [...picked].sort((a, b) => a - b)
  const window = []
  for (const i of selected) {
    const e = list[i]
    const text = String(e.text).trim()
    if (e.session && text.length <= 36 && /^(?:可以|好的?|行|是的?|就按|按[照这那第]|用[这那第]|选|第|同意|继续|对[，。！]|没错|不要|改成|那个|这个|照[这那]|确认|没问题|[a-d1-9](?:$|[，。 ]))/i.test(text)) {
      for (let j = i - 1; j >= 0; --j) {
        const prev = list[j]
        if (prev?.kind !== 'message' || prev.session !== e.session) continue
        const context = clip(prev.text, 120)
        if (prev.role === 'assistant' && context && !context.startsWith('[已过滤')) {
          window.push({ id: prev.id, role: 'assistant', text: context, at: prev.at, session: e.session })
        }
        break
      }
    }
    window.push({ id: e.id, role: 'user', text, at: e.at, session: e.session ?? null })
  }
  const oldest = Date.parse(list[queue[0]]?.at)
  return { window, pending: queue.length, rest: queue.length - selected.length,
    oldestAt: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
    progress: processed => {
      const ids = new Set(processed.filter(m => m.role === 'user' && m.id).map(m => m.id))
      const remaining = queue.filter(i => !(processed === window ? picked.has(i) : ids.has(list[i].id)))
      const gap = remaining[0] ?? list.length
      const prefix = users.findLast(i => i < gap)
      return { lastId: list[prefix]?.id ?? cursor?.id ?? null,
        done: users.filter(i => i > gap && (done.has(list[i].id) || ids.has(list[i].id))).map(i => list[i].id),
        rest: remaining.length, span: list.slice(gap).filter(e => e?.kind === 'message' && e.role === 'user').length }
    } }
}

export function selectReviewWindow(events, options = {}) {
  return reviewBatch(events, options).window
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

export function buildUserReviewPrompt({ state, events = [], nowMs = Date.now(), options = {}, batch } = {}) {
  const cfg = userReviewConfig(options)
  const window = batch?.window ?? selectReviewWindow(events, cfg)
  if (!window.some((message) => message.role === 'user')) return null

  const observations = observationList(state)
  // 软阈值只改变复查顺序，不因超量删除或额外调用模型。
  if (observations.length >= USER_REVIEW.reviewThreshold) {
    observations.sort((a, b) => Number(isConfidentObservation(a)) - Number(isConfidentObservation(b)))
  }
  const existing = observations.slice(0, cfg.existingMax)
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
    ...(observations.length >= USER_REVIEW.reviewThreshold ? ['优先复查已有的低置信度观察，避免为相同偏好新建标签。'] : []),
    '助手消息只用于理解同会话的短回复，不能从简短同意推断长期偏好。',
    `一次最多提 ${cfg.maxPerRun} 条；没有值得记的就返回空数组。宁缺毋滥。`,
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
