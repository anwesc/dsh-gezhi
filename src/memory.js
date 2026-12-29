/**
 * 记忆：索引挑选、强度衰减、折叠候选、检索。
 *
 * 三层：
 *   内容 —— journal 里的 page 事件（append-only，真源）
 *   索引 —— 每轮注入的几行，按「固定 / 强度 / 命中」挑
 *   强度 —— 这里按 now 算，不落盘：同一份 journal 在不同时刻渲染出不同索引，
 *           但重放出来的 state 永远一样（和心情衰减同一套哲学）。
 *
 * 这个文件是纯函数：不读文件、不写事件、不调模型。
 */

import { GLOBAL as SCOPE_GLOBAL, WORKSPACE as SCOPE_WORKSPACE, allowedScopes, pageAllowed, pageScope, scopeKey, workspaceKeys } from './scope.js'

export const MEMORY = {
  /** 强度减半天数 */
  halfLifeDays: 21,
  /** 分级权重；salience 1 直接恒为 1，不走衰减 */
  salienceWeight: { 1: 1, 2: 0.6, 3: 0.3 },
  /** 每次被召回加一点强度，避免"重要的东西因为没人问就被埋掉" */
  recallBonus: 0.15,
  recallBonusCap: 0.45,
  /** 索引（工作区块）：总字数、单行字数；条数由字数预算决定 */
  indexMaxChars: 900,
  /** 全局块独立预算：总字数（别让全局 salience 1 挤掉项目细节） */
  globalMaxChars: 600,
  /** 两块各自的标题；persona_recall 能跨范围搜（默认当前工作区 + 全局） */
  globalHeader: '【记忆】全局·偏好、约定、长期判断（要细节就调 persona_recall）：',
  workspaceHeader: '【记忆】当前工作区·这个项目的事（要细节就调 persona_recall）：',
  lineMaxChars: 68,
  /** 同标签自动连边：每页最多连几个邻居；0 表示只认手写的 links */
  autoLinkNeighbors: 3,
  /** 强度 ≥ 此值常驻索引 */
  strongThreshold: 0.5,
  /** 强度低于此值退出索引，只能显式召回 */
  hideBelow: 0.2,
  /** 折叠：多久没召回、强度低到多少、同 tag 至少几条 */
  foldAfterDays: 30,
  foldBelowStrength: 0.4,
  foldMinGroup: 3,
  /** 注入命中后，多久内不重复记 recall（避免刷事件） */
  weakRecallHours: 6,
  /** 折叠提醒：每多少轮提一次、一次会话最多提几次 */
  foldEveryTurns: 30,
  /** 单条正文上限 */
  contentMaxChars: 2000,
}

const DAY_MS = 86400000

export function normalizeTags(input) {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，、\s]+/)
      : []
  const out = []
  for (const item of raw) {
    const tag = String(item ?? '').trim()
    if (tag && !out.includes(tag)) out.push(tag)
  }
  return out.slice(0, 8)
}

/** 关联页：path 形式，最多 5 条；非法/重复的丢掉 */
export function normalizeLinks(input) {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，、\s]+/)
      : []
  const out = []
  for (const item of raw) {
    const link = String(item ?? '').trim().toLowerCase()
    if (!link || !/^[a-z0-9][a-z0-9/_-]{0,79}$/.test(link)) continue
    if (!out.includes(link)) out.push(link)
  }
  return out.slice(0, 5)
}

export function truncate(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!max || value.length <= max) return value
  return `${value.slice(0, Math.max(1, max - 1))}…`
}

/** 可见 = 没被忘、没被折叠进别的页 */
export function isVisible(page) {
  return Boolean(page) && !page.forgottenAt && !page.supersededBy
}

/**
/**
 * 这条记忆还能当事实用吗：没忘、没被折叠、也没被推翻。
 * 索引、折叠、健康统计用它；召回仍然能翻到失效的条（会标出来）。
 */
export function isActive(page) {
  return isVisible(page) && !page.invalidAt
}

/**
 * 这条记忆记的是谁：'self'=我自己（格·记忆），'user'=对老大的观察（用户模型）。
 * 旧事件没有这个字段，一律按 self 处理。
 */
export function subjectOf(page) {
  return page?.subject === 'user' ? 'user' : 'self'
}

/**
 * 这条记忆属于哪个项目：projects/<名>/… 直接取；摘要/折叠页看来源，
 * 认不出项目的来源（如 notes/…）不参与判断；剩下的来源全落在同一个项目才算它的，
 * 混了或一个都认不出就当全局（返回 null）。
 */
export function projectOf(page, pages = {}, seen = new Set()) {
  if (!page || seen.has(page.path)) return null
  seen.add(page.path)
  const direct = /^projects\/([^/]+)/i.exec(page.path ?? '')?.[1]
  if (direct) return direct.toLowerCase()
  const sources = page.sources ?? []
  if (!sources.length) return null
  const found = new Set(
    sources.map((path) => projectOf(pages[path] ?? { path }, pages, seen)).filter(Boolean),
  )
  return found.size === 1 ? [...found][0] : null
}

/**
 * 强度：分级权重 × 时间衰减 + 召回加成，封顶 1。
 * salience 1 或 pinned 恒为 1——"重要的永远在"。
 */
export function strengthOf(page, nowMs = Date.now(), options = {}) {
  if (!page) return 0
  if (page.invalidAt) return 0
  // 依据查出来变过、模型还没拿准的，先别占索引前排
  const unsure = page.basisState === 'gone' || page.basisState === 'changed' ? 0.6 : 1
  if (page.pinned || page.salience === 1) return 1
  const cfg = { ...MEMORY, ...options }
  const base = cfg.salienceWeight?.[page.salience] ?? cfg.salienceWeight?.[2] ?? 0.6
  const anchor = Date.parse(page.lastRecallAt ?? page.updatedAt ?? page.at ?? '')
  const days = Number.isFinite(anchor) ? Math.max(0, (nowMs - anchor) / DAY_MS) : 0
  const recency = Math.pow(0.5, days / Math.max(1, cfg.halfLifeDays))
  const bonus = Math.min(cfg.recallBonusCap, Math.max(0, page.recallCount ?? 0) * cfg.recallBonus)
  return Math.min(1, unsure * Math.max(0, base * recency + bonus))
}

/** 粗略命中：标签/路径出现在这句话里就算；中文不切词，够用 */
export function matchScore(page, cue) {
  const text = String(cue ?? '').toLowerCase()
  if (!text || !page) return 0
  let score = 0
  const path = String(page.path ?? '').toLowerCase()
  if (path && text.includes(path)) score += 3
  for (const tag of page.tags ?? []) {
    const value = String(tag).toLowerCase()
    if (value.length >= 2 && text.includes(value)) score += 3
  }
  return score
}

function lineFor(page, cfg) {
  const head = `- [${page.path}] ${truncate(page.title || page.path, 18)}`
  const gist = truncate(page.gist || page.content, 40)
  const line = gist ? `${head}：${gist}` : head
  return line.length > cfg.lineMaxChars ? `${line.slice(0, cfg.lineMaxChars - 1)}…` : line
}

/**
 * 挑这一轮要注入的记忆目录。
 * 命中页的邻居也算「沾边」：分数减半补进来，但强度低于 hideBelow 的仍然不复活。
 * options.subject = 'self' | 'user' 时只挑这一边（格·记忆与用户模型分开注入）。
 * @returns {{text:string, selected:Array<{path:string, via:'fixed'|'strong'|'hit', linked?:boolean}>, lines:string[]}}
 */
/**
 * 页的"最近动过"时间，用来挑自动连边的邻居。
 */
function anchorOf(page) {
  return Date.parse(page?.lastRecallAt ?? page?.updatedAt ?? page?.at ?? '') || 0
}

/**
 * 有效连边：手写的 links + 同标签的近邻。
 *
 * 手写 links 靠记的时候想起来，实际大半页都是孤点；同标签兜底，
 * 不写数据、不改 journal，重放时现算，图谱和索引看到的是同一份。
 */
export function autoLinks(pages = [], options = {}) {
  const cfg = { ...MEMORY, ...options }
  const max = Math.max(0, Number(cfg.autoLinkNeighbors ?? MEMORY.autoLinkNeighbors))
  const tagsOf = (page) =>
    Array.isArray(page.tags) ? page.tags.filter((tag) => typeof tag === 'string' && tag.trim()) : []
  const map = new Map()
  for (const page of pages) {
    const explicit = (page.links ?? []).filter((link) => typeof link === 'string' && link && link !== page.path)
    map.set(page.path, [...new Set(explicit)])
  }
  if (!(max > 0)) return map
  const byTag = new Map()
  for (const page of pages) {
    for (const tag of tagsOf(page)) {
      if (!byTag.has(tag)) byTag.set(tag, [])
      byTag.get(tag).push(page)
    }
  }
  for (const page of pages) {
    const mine = map.get(page.path)
    const seen = new Set(mine)
    const nearby = []
    for (const tag of tagsOf(page)) {
      for (const other of byTag.get(tag) ?? []) {
        if (other.path === page.path || seen.has(other.path)) continue
        seen.add(other.path)
        nearby.push({ path: other.path, at: anchorOf(other) })
      }
    }
    nearby.sort((a, b) => b.at - a.at)
    for (const item of nearby.slice(0, max)) mine.push(item.path)
  }
  return map
}

/** 可见页的有效连边表：path → [path] */
export function linkMap(state, options = {}) {
  const pages = Object.values(state?.pages ?? {}).filter((page) => isVisible(page))
  return autoLinks(pages, options)
}

/**
 * 从一组候选页里挑一块索引（全局块/工作区块各调一次，预算互不影响）。
 * 命中页的邻居只在本块内扩散，不把另一个范围的东西带进来。
 */
/** 把选好的条目按字数预算装进一块索引；装不下就停，不再有行数上限。 */
function packIndexBlock(chosen, candidates, cfg, opts) {
  const empty = { text: '', selected: [], lines: [], candidates, omitted: candidates, chars: 0, budgetChars: Number(opts.maxChars) || 0 }
  const header = opts.header
  if (!chosen.length) return empty
  const budget = Math.max(0, Number(opts.maxChars) - header.length - 1)
  const lines = []
  const selected = []
  let used = 0
  for (const item of chosen) {
    const line = lineFor(item.page, cfg)
    if (used + line.length > budget) break
    lines.push(line)
    used += line.length + 1
    const entry = {
      path: item.page.path,
      via: item.via ?? (item.page.pinned || item.page.salience === 1 ? 'fixed' : item.hit > 0 ? 'hit' : 'strong'),
      scope: opts.scope,
    }
    if (item.linked) entry.linked = true
    selected.push(entry)
  }
  if (!lines.length) return empty
  return {
    text: `${header}\n${lines.join('\n')}`,
    selected,
    lines,
    candidates,
    omitted: Math.max(0, candidates - lines.length),
    chars: used,
    budgetChars: Number(opts.maxChars) || 0,
  }
}

function pickIndexBlock(pages, cfg, nowMs, cue, opts) {
  const fixed = []
  const rest = []
  for (const page of pages) {
    const strength = strengthOf(page, nowMs, cfg)
    if (page.pinned || page.salience === 1) fixed.push({ page, strength, hit: 0 })
    else rest.push({ page, strength, hit: matchScore(page, cue), linked: false })
  }

  const baseHits = rest.filter((item) => item.hit > 0 && item.strength >= cfg.hideBelow)
  const byPath = new Map(rest.map((item) => [item.page.path, item]))
  const linksOf = autoLinks(pages, cfg)
  for (const item of baseHits) {
    for (const link of linksOf.get(item.page.path) ?? []) {
      const target = byPath.get(link)
      if (!target || target.hit > 0 || target.strength < cfg.hideBelow) continue
      target.hit = Math.max(1, Math.floor(item.hit / 2))
      target.linked = true
    }
  }

  const strong = rest
    .filter((item) => item.strength >= cfg.strongThreshold)
    .sort((a, b) => b.strength - a.strength)
  const hits = rest
    .filter((item) => item.strength < cfg.strongThreshold && item.hit > 0 && item.strength >= cfg.hideBelow)
    .sort((a, b) => b.hit - a.hit || b.strength - a.strength)

  const chosen = [...fixed, ...strong, ...hits]
  const candidates = fixed.length + strong.length + hits.length
  return packIndexBlock(chosen, candidates, cfg, opts)
}

/** 自选索引：按用户勾选的 path 顺序取当前范围里仍生效的页，不看强度。 */
function manualIndexBlock(pages, cfg, opts, paths) {
  const byPath = new Map(pages.map((page) => [page.path, page]))
  const chosen = []
  const seen = new Set()
  for (const raw of Array.isArray(paths) ? paths : []) {
    const path = String(raw ?? '')
    if (!path || seen.has(path)) continue
    seen.add(path)
    const page = byPath.get(path)
    if (page) chosen.push({ page, via: 'manual' })
  }
  return packIndexBlock(chosen, chosen.length, cfg, opts)
}

/**
 * 挑这一轮要注入的记忆目录：全局块 + 当前工作区块，两块各自标题、各自预算。
 * 其他工作区的记忆不注入（要用 persona_recall 跨范围搜）。
 * options.workspace = 当前工作区 id；options.cwd 用来兼容旧页（legacy:<目录段>）。
 * @returns {{text:string, blocks:{global:object, workspace:object}, selected:Array<{path:string, via:'fixed'|'strong'|'hit', linked?:boolean, scope:'global'|'workspace'}>, lines:string[], candidates:number}}
 */
export function memoryIndex(state, nowMs = Date.now(), cue = '', options = {}) {
  const cfg = { ...MEMORY, ...options }
  const subject = cfg.subject
  const pages = state?.pages ?? {}
  const keys = workspaceKeys(cfg.workspace, cfg.cwd)
  const showAll = cfg.scope === 'all'
  const overrides = showAll ? null : (state?.indexOverrides ?? {})
  const globalPages = []
  const workspacePages = []
  for (const page of Object.values(pages)) {
    if (!isActive(page)) continue
    if (subject && subjectOf(page) !== subject) continue
    const info = pageScope(page, pages)
    if (info.scope === SCOPE_GLOBAL) globalPages.push(page)
    else if (showAll || keys.has(info.workspace)) workspacePages.push(page)
  }
  const headerOverride = cfg.header
  const globalOpts = {
    header: headerOverride ?? cfg.globalHeader,
    maxChars: cfg.globalMaxChars,
    scope: SCOPE_GLOBAL,
  }
  const workspaceOpts = {
    header: headerOverride ?? cfg.workspaceHeader,
    maxChars: cfg.indexMaxChars,
    scope: SCOPE_WORKSPACE,
  }
  const globalOverride = overrides?.global
  const global = globalOverride && Array.isArray(globalOverride.paths)
    ? manualIndexBlock(globalPages, cfg, globalOpts, globalOverride.paths)
    : pickIndexBlock(globalPages, cfg, nowMs, cue, globalOpts)

  // 工作区块可能同时命中工作区 id 和旧目录名的几个桶；逐桶看有没有自选覆盖。
  // 被自选的桶只用它勾选的路径（不再自动挑）；没被自选的桶照常按强度/命中挑。
  const manualBuckets = new Map()
  const autoPages = []
  for (const page of workspacePages) {
    const info = pageScope(page, pages)
    const override = overrides?.[`${SCOPE_WORKSPACE}:${info.workspace}`]
    if (!override || !Array.isArray(override.paths)) {
      autoPages.push(page)
      continue
    }
    const key = `${SCOPE_WORKSPACE}:${info.workspace}`
    if (!manualBuckets.has(key)) manualBuckets.set(key, { paths: override.paths, pages: new Map() })
    manualBuckets.get(key).pages.set(page.path, page)
  }
  const orderedManual = []
  const seenManual = new Set()
  for (const bucket of manualBuckets.values()) {
    for (const raw of bucket.paths) {
      const path = String(raw ?? '')
      if (!path || seenManual.has(path)) continue
      const page = bucket.pages.get(path)
      if (!page) continue
      seenManual.add(path)
      orderedManual.push({ page, via: 'manual' })
    }
  }
  const hasManual = manualBuckets.size > 0
  let workspace
  if (!hasManual) {
    workspace = pickIndexBlock(workspacePages, cfg, nowMs, cue, workspaceOpts)
  } else {
    const autoBlock = autoPages.length
      ? pickIndexBlock(autoPages, cfg, nowMs, cue, workspaceOpts)
      : { selected: [], candidates: 0 }
    const autoByPath = new Map(autoPages.map((page) => [page.path, page]))
    const chosen = [
      ...orderedManual,
      ...autoBlock.selected.map((entry) => ({ page: autoByPath.get(entry.path), via: entry.via, linked: entry.linked })).filter((item) => item.page),
    ]
    workspace = packIndexBlock(chosen, orderedManual.length + autoBlock.candidates, cfg, workspaceOpts)
  }
  const text = [global.text, workspace.text].filter(Boolean).join('\n')
  return {
    text,
    blocks: { global, workspace },
    selected: [...global.selected, ...workspace.selected],
    lines: [...global.lines, ...workspace.lines],
    candidates: global.candidates + workspace.candidates,
  }
}

/**
 * 折叠候选：同 tag ≥3 条、够冷、够久没被召回、不是重要记忆。
 * 只给建议，压不压、怎么压由模型决定（persona_digest）。
 */
export function foldCandidates(state, nowMs = Date.now(), options = {}) {
  const cfg = { ...MEMORY, ...options }
  const allowed = allowedScopes(options)
  const pages = state?.pages ?? {}
  const groups = new Map()
  for (const page of Object.values(pages)) {
    if (!isActive(page)) continue
    if (!pageAllowed(page, pages, allowed)) continue
    if (page.kind === 'fold' || page.source === 'digest') continue
    if (page.salience === 1 || page.pinned) continue
    if (strengthOf(page, nowMs, cfg) >= cfg.foldBelowStrength) continue
    const anchor = Date.parse(page.lastRecallAt ?? page.updatedAt ?? page.at ?? '')
    if (!Number.isFinite(anchor)) continue
    if ((nowMs - anchor) / DAY_MS < cfg.foldAfterDays) continue
    const tag = normalizeTags(page.tags)[0]
    if (!tag) continue
    // 同 tag 但不同范围不混桶：全局的归全局，每个工作区各归各的
    const info = pageScope(page, pages)
    const key = `${scopeKey(page, pages)}\u0000${tag}`
    const group = groups.get(key) ?? { tag, scope: info.scope, workspace: info.workspace ?? null, paths: [] }
    group.paths.push(page.path)
    groups.set(key, group)
  }
  return [...groups.values()]
    .filter((group) => group.paths.length >= cfg.foldMinGroup)
    .sort((a, b) => b.paths.length - a.paths.length)
}

/** 按关键词搜（空格分隔，全部命中才要），标签/路径精确命中加权；命中页的邻居补半档 */
export function searchPages(state, query, limit = 3, options = {}) {
  const allowed = allowedScopes(options)
  const pages = state?.pages ?? {}
  const terms = String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (!terms.length) return []
  const hits = []
  for (const page of Object.values(pages)) {
    if (!isVisible(page)) continue
    if (options.subject && subjectOf(page) !== options.subject) continue
    if (!pageAllowed(page, pages, allowed)) continue
    const hay = [page.path, page.title, page.gist, (page.tags ?? []).join(' '), page.content].join(' ').toLowerCase()
    let score = 0
    let all = true
    for (const term of terms) {
      if (!hay.includes(term)) {
        all = false
        break
      }
      score += Math.min(6, term.length)
    }
    if (!all) continue
    if ((page.tags ?? []).some((tag) => terms.includes(String(tag).toLowerCase()))) score += 6
    if (terms.some((term) => String(page.path).toLowerCase().includes(term))) score += 4
    score += strengthOf(page, Date.now(), options) * 2
    if (page.invalidAt) score -= 3
    hits.push({ page, score })
  }
  hits.sort((a, b) => b.score - a.score)

  // 一跳：直接命中的页，它关联的页也拉进来，分数减半（只从最靠前的几条扩散）
  const seen = new Set(hits.map((hit) => hit.page.path))
  const linked = []
  for (const hit of hits.slice(0, 3)) {
    for (const path of hit.page.links ?? []) {
      if (seen.has(path)) continue
      const page = state?.pages?.[path]
      if (!isVisible(page)) continue
      if (options.subject && subjectOf(page) !== options.subject) continue
      if (!pageAllowed(page, pages, allowed)) continue
      seen.add(path)
      linked.push({ page, score: hit.score * 0.5 })
    }
  }

  return [...hits, ...linked]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((hit) => hit.page)
}

export function memoryStats(state, subject, options = {}) {
  const all = Object.values(state?.pages ?? {})
  const pages = subject ? all.filter((page) => subjectOf(page) === subject) : all
  const visible = pages.filter(isVisible)
  const active = pages.filter(isActive)
  const linksOf = linkMap(state, options)
  const outgoing = visible.filter((page) => (linksOf.get(page.path) ?? []).length > 0)
  const incoming = new Set()
  for (const page of visible) {
    for (const link of linksOf.get(page.path) ?? []) incoming.add(link)
  }
  return {
    total: pages.length,
    visible: visible.length,
    folded: visible.filter((page) => page.kind === 'fold').length,
    superseded: pages.filter((page) => page.supersededBy).length,
    invalid: pages.filter((page) => page.invalidAt && !page.forgottenAt).length,
    active: active.length,
    forgotten: pages.filter((page) => page.forgottenAt).length,
    linked: outgoing.length,
    isolated: visible.filter((page) => !(linksOf.get(page.path) ?? []).length && !incoming.has(page.path)).length,
  }
}
