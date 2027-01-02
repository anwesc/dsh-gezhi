/**
 * 自动巩固：没人在说话的时候，把放久了的旧记忆压成一条摘要。
 *
 * 规则是"冷、旧、不重"。模型只负责改写文字，选谁、什么时候动手、
 * 一天最多几次，全在代码里定死，不交给模型判断。
 */
import { isActive, strengthOf, subjectOf, truncate } from './memory.js'
import { pageScope, parseTargetScope, scopeKeyOf } from './scope.js'

export const DISTILL = {
  /** 关着的话，只在对话里手动整理 */
  enabled: true,
  /** 回合结束后多久没动静才动手（分钟） */
  idleMinutes: 30,
  /** 少于这么多条就不值得跑一次模型 */
  minCandidates: 3,
  /** 一次最多压几条 */
  maxPerRun: 10,
  /** 一天最多几次 */
  maxPerDay: 1,
  /** 至少放了这么多天 */
  minAgeDays: 7,
  /** 强度低于这个才算"冷" */
  maxStrength: 0.5,
  /** 喂给模型的正文上限（字符） */
  contentMaxChars: 2400,
  /** 摘要每行字数、行数上限 */
  lineChars: 60,
  maxLines: 6,
}

const DAY_MS = 24 * 60 * 60 * 1000

function cleanText(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!max || text.length <= max) return text
  return `${text.slice(0, Math.max(1, max - 1))}…`
}

/** 本地日期键，用来数"今天跑过几次" */
export function dayKey(nowMs = Date.now()) {
  const date = new Date(nowMs)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 今天还能不能跑 */
export function canRun(counter, nowMs = Date.now(), options = {}) {
  const cfg = { ...DISTILL, ...options }
  const today = dayKey(nowMs)
  const count = counter && counter.day === today ? Number(counter.count) || 0 : 0
  return { ok: cfg.enabled !== false && count < cfg.maxPerDay, count, today }
}

/** 跑完一次之后的计数 */
export function nextCounter(counter, nowMs = Date.now()) {
  const today = dayKey(nowMs)
  const count = counter && counter.day === today ? Number(counter.count) || 0 : 0
  return { day: today, count: count + 1, at: new Date(nowMs).toISOString() }
}

/**
 * 挑这一批该压的：可见、不永远记得、不固定、不是摘要本身、够旧、够冷。
 * 越旧越靠前。
 */
export function pickCandidates(state, nowMs = Date.now(), options = {}) {
  const cfg = { ...DISTILL, ...options }
  const buckets = new Map()
  for (const page of Object.values(state?.pages ?? {})) {
    if (!isActive(page)) continue
    if (page.kind === 'fold' || page.source === 'digest') continue
    if (page.salience === 1 || page.pinned) continue
    const anchor = Date.parse(page.updatedAt ?? page.at ?? '')
    if (!Number.isFinite(anchor)) continue
    if ((nowMs - anchor) / DAY_MS < cfg.minAgeDays) continue
    if (strengthOf(page, nowMs) >= cfg.maxStrength) continue
    // 范围和主体都要分桶：自我记忆和“关于你的记忆”不能折进同一条摘要
    const key = `${scopeKeyOf(pageScope(page, state.pages))}|${subjectOf(page)}`
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push({ page, anchor })
  }
  // 一次整理只动一个范围（全局或某个工作区），不同范围不混在一条摘要里
  const groups = [...buckets.entries()].map(([key, list]) => {
    const split = key.lastIndexOf('|')
    return { key, scopeKey: key.slice(0, split), list: list.sort((a, b) => a.anchor - b.anchor) }
  })
  // 手动指定范围时只取那个范围；否则还是挑候选最多的一个范围
  const only = parseTargetScope(options.scope, options.workspace)
  let picked
  if (only) {
    picked = groups.filter(group => group.scopeKey === only.key).sort((a, b) => b.list.length - a.list.length)[0]?.list ?? []
  } else {
    groups.sort((a, b) => b.list.length - a.list.length || a.list[0].anchor - b.list[0].anchor)
    picked = groups[0]?.list ?? []
  }
  return picked.slice(0, cfg.maxPerRun).map((item) => item.page)
}

/** 这批记忆里出现最多的标签，没标签就返回 null */
export function dominantTag(pages) {
  const counts = new Map()
  for (const page of pages ?? []) {
    for (const tag of page.tags ?? []) {
      const value = String(tag).trim()
      if (!value) continue
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
  }
  let best = null
  let bestCount = 0
  for (const [tag, count] of counts) {
    if (count > bestCount) {
      best = tag
      bestCount = count
    }
  }
  return best
}

export function distillTitle(pages) {
  const tag = dominantTag(pages)
  const head = tag ? `${tag}·早期记忆` : '早期记忆'
  return truncate(`${head}（${(pages ?? []).length} 条）`, 40)
}

/** 摘要页的 path：digest/<标签>-<日期>，重名加序号 */
export function distillPath(state, pages, nowMs = Date.now()) {
  const tag = dominantTag(pages)
  const base = String(tag ?? 'summary')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const date = dayKey(nowMs).replace(/-/g, '')
  const stem = `digest/${base || 'summary'}-${date}`
  const scope = sharedScope(state, pages)
  if (scope.scope === 'workspace') return uniqueDistillPath(state, `${stem}-${String(scope.workspace).slice(0, 8)}`)
  let path = stem
  let n = 2
  while (state?.pages?.[path]) {
    path = `${stem}-${n}`
    n += 1
  }
  return path
}

function uniqueDistillPath(state, stem) {
  let path = stem
  let n = 2
  while (state?.pages?.[path]) {
    path = `${stem}-${n}`
    n += 1
  }
  return path
}

/** 一批页共同的显式范围：同属一个工作区 → workspace；否则 global（混合的老数据按 global 兜底） */
function sharedScope(state, pages) {
  const infos = (pages ?? []).map((page) => pageScope(page, state?.pages))
  const keys = new Set(infos.map(scopeKeyOf))
  if (keys.size > 1) throw new Error('混范围的记忆不能合并成一条摘要')
  const info = infos[0]
  return info?.scope === 'workspace' ? info : { scope: 'global', workspace: null }
}

/** 一批页必须同一边：self（我的记忆）或 user（关于你的记忆），混了就不合并 */
function sharedSubject(pages) {
  const subjects = new Set((pages ?? []).map(subjectOf))
  if (subjects.size > 1) throw new Error('不同主体的记忆不能合并成一条摘要')
  return subjects.has('user') ? 'user' : 'self'
}

/** 给模型的两段话：只让它改写，不让它决定留谁 */
export function buildDistillPrompt(pages, options = {}) {
  const cfg = { ...DISTILL, ...options }
  const system = [
    '你在整理一个长期记忆库。把下面的旧记忆合并成一条摘要：',
    '- 只保留现在仍然成立的事实、结论、偏好、约定和边界',
    '- 丢掉过程、时间点、寒暄和重复',
    '- 不编造，不扩展原文没有的信息',
    `- 输出 3-${cfg.maxLines} 行，每行以「- 」开头，每行不超过 ${cfg.lineChars} 字`,
    '- 只输出这些行，不要标题，不要解释',
  ].join('\n')
  const body = (pages ?? [])
    .map((page) => {
      const content = cleanText(page.content ?? page.gist ?? '', 400)
      return `- [${page.path}] ${page.title}：${content}`
    })
    .join('\n')
  const user = `现有记忆：\n${truncate(body, cfg.contentMaxChars)}`
  return { system, user }
}

/** 从模型输出里只取「- 」开头的行 */
export function parseDistill(text, options = {}) {
  const cfg = { ...DISTILL, ...options }
  const lines = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const trimmed = raw.trim()
    // 标题行不是正文，直接丢
    if (!trimmed || /^#{1,6}\s/.test(trimmed)) continue
    const line = trimmed
      .replace(/^(?:[-*•]|\d+[.、)])\s*/, '')
      .trim()
    if (!line) continue
    const value = truncate(line, cfg.lineChars)
    if (value.length < 2) continue
    if (lines.includes(value)) continue
    lines.push(value)
    if (lines.length >= cfg.maxLines) break
  }
  return lines
}

/** 组装一条 fold 事件：原条目标记被取代，摘要页接住它们 */
export function buildFoldDraft(state, pages, lines, nowMs = Date.now(), options = {}) {
  const cfg = { ...DISTILL, ...options }
  const scope = sharedScope(state, pages)
  const subject = sharedSubject(pages)
  const text = (lines ?? []).map((line) => `- ${line}`).join('\n')
  const tag = dominantTag(pages)
  return {
    kind: 'fold',
    into: distillPath(state, pages, nowMs),
    from: (pages ?? []).map((page) => page.path),
    title: distillTitle(pages),
    content: text,
    gist: (lines ?? [])[0] ? truncate(lines[0], 40) : truncate(text, 40),
    tags: tag ? [tag] : [],
    salience: 2,
    source: 'digest',
    auto: true,
    maxChars: cfg.contentMaxChars,
    subject,
    scope: scope.scope,
    workspace: scope.scope === 'workspace' ? scope.workspace : null,
  }
}
