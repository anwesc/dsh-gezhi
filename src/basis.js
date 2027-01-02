// 记忆的「依据」：这条事实凭什么成立。
//
// 大多数记忆挂的是习惯和约定，不需要依据。少数挂的是代码位置——
// 「btctl 预检在 server/main.py 的 needs_confirm」这类，代码一改就过时。
//
// 所以依据不存成一句话（存了没人查就是装饰），存成一枚能验证的指针：
//   { path: 'src/memory.js', symbol: 'strengthOf', at: <写入时间>, repo: <相对路径的基准> }
//
// 校验只给粗信号（文件在不在、符号还在不在、文件动没动过），
// 「这条事实还成不成立」交给模型读代码判——插件只负责把它摇醒。
//
// 跨机器是硬边界：路径在另一台机器上不存在很正常，所以 missing 只标记、
// 绝不自动删；只有「文件在、但符号没了」「文件改过了」才交给模型复核。

import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

export const BASIS = {
  enabled: true,
  checkMinutes: 120, // 距上次检查的分钟数（0 = 每回合结束只做本地检查）
  maxPerCheck: 20, // 一次最多看多少条
  minAgeMinutes: 30, // 刚写的不查（可能人还没写完代码）
  maxReviews: 1, // 一次最多让模型复核几条（花钱的地方）
  snippetChars: 700, // 复核时给模型看多少代码
  symbolRadius: 6, // 符号周围取几行
  lineChars: 60,
}

// 「src/memory.js#strengthOf」→ { path, symbol }
// 行号（:82）一律丢掉：行号必死，存了只会一直误报。整条只存路径也合法。
export function parseBasis(text, options = {}) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const [head, ...rest] = raw.split('#')
  const symbol = rest.join('#').trim().slice(0, 80)
  let path = head.trim().slice(0, 240)
  // 去掉尾部的 :行号 / :行号-行号
  path = path.replace(/:\d+(-\d+)?$/, '').trim()
  if (!path) return null
  // 指针得像个路径：有分隔符或扩展名，不能是一句人话
  if (/\s/.test(path) || !/[/\\.]/.test(path)) return null
  const basis = { path }
  if (symbol) basis.symbol = symbol
  basis.at = Number(options.at) || Date.now()
  if (options.repo) basis.repo = String(options.repo)
  return basis
}

export function basisLabel(basis) {
  if (!basis?.path) return ''
  return basis.symbol ? `${basis.path}#${basis.symbol}` : basis.path
}

export function resolveBasisFile(basis, options = {}) {
  if (!basis?.path) return ''
  if (isAbsolute(basis.path)) return basis.path
  const repo = basis.repo || options.repo
  if (!repo || !isAbsolute(repo)) return ''
  return resolve(repo, basis.path)
}

function readSnippet(file, symbol, limits) {
  try {
    const text = readFileSync(file, 'utf8')
    if (!symbol) return text.slice(0, limits.snippetChars)
    const lines = text.split(/\r?\n/)
    const hit = lines.findIndex((line) => line.includes(symbol))
    if (hit < 0) return ''
    const from = Math.max(0, hit - limits.symbolRadius)
    const to = Math.min(lines.length, hit + limits.symbolRadius + 1)
    return lines.slice(from, to).join('\n').slice(0, limits.snippetChars)
  } catch {
    return ''
  }
}

// 只读盘，不发请求。state: none / ok / changed / gone / missing
export function checkBasis(page, options = {}) {
  const limits = { ...BASIS, ...(options.limits ?? {}) }
  const basis = page?.basis
  if (!basis?.path) return { state: 'none' }
  const file = resolveBasisFile(basis, options)
  if (!file) return { state: 'none' }
  if (!existsSync(file)) return { state: 'missing', file, label: basisLabel(basis) }
  let stat = null
  try {
    stat = statSync(file)
  } catch {
    return { state: 'missing', file, label: basisLabel(basis) }
  }
  const since = Number(basis.at) || 0
  const changed = stat.mtimeMs > since + 1000
  let snippet = ''
  let gone = false
  if (basis.symbol) {
    snippet = readSnippet(file, basis.symbol, limits)
    gone = snippet === ''
  }
  if (gone) return { state: 'gone', file, snippet, label: basisLabel(basis) }
  return { state: changed ? 'changed' : 'ok', file, snippet, label: basisLabel(basis) }
}

  // 哪些页该查：还有效、有依据、不是整理页、刚写的先放过
export function pickChecks(state, nowMs = Date.now(), options = {}) {
  const limits = { ...BASIS, ...options }
  const minAgeMs = Math.max(0, Number(limits.minAgeMinutes) || 0) * 60 * 1000
  const out = []
  for (const page of Object.values(state?.pages ?? {})) {
    if (!page?.basis?.path) continue
    if (options.requireBound && !resolveBasisFile(page.basis)) continue
    if (page.forgottenAt || page.supersededBy || page.invalidAt) continue
    if (page.kind === 'fold' || page.source === 'digest') continue
    const written = Number(page.basis.at) || Number(Date.parse(page.updatedAt ?? page.at ?? '')) || 0
    if (written && nowMs - written < minAgeMs) continue
    out.push(page)
  }
  out.sort((a, b) => (Number(a.basisCheckedAt) || 0) - (Number(b.basisCheckedAt) || 0))
  return out.slice(0, Math.max(1, Number(limits.maxPerCheck) || BASIS.maxPerCheck))
}

export const REVIEW_SYSTEM = [
  '你在核对一条记忆还成不成立。',
  '规则：只根据给出的代码判断，不要猜。',
  '输出恰好一行，三选一：',
  '- keep —— 依据变了但这条记忆照样成立',
  '- update —— 事实成立，但依据换了地方；后面跟新的指针，格式 路径#符号',
  '- drop —— 事实已经不成立；后面跟一句为什么',
].join('\n')

export function buildReviewPrompt(page, checked, options = {}) {
  const limits = { ...BASIS, ...options }
  const why = {
    gone: '文件还在，但里面找不到原来那个符号了（多半改名或挪走了）',
    changed: '文件改过了（内容可能已变）',
    missing: '文件不在了（也可能只是换了台机器）',
  }[checked?.state] ?? '未知'
  const user = [
    `记忆：${page?.title ?? ''}`,
    String(page?.content ?? '').slice(0, 1200),
    '',
    `原来的依据：${checked?.label ?? basisLabel(page?.basis)}`,
    `现在的情况：${why}`,
    checked?.snippet ? `\n当前代码片段：\n${checked.snippet.slice(0, limits.snippetChars)}` : '',
  ].join('\n')
  return { system: REVIEW_SYSTEM, user }
}

export function parseReview(text) {
  const line = String(text ?? '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => /^(keep|update|drop)\b/i.test(item.replace(/^[-*•]\s*/, '')))
  if (!line) return { decision: 'unsure' }
  const clean = line.replace(/^[-*•]\s*/, '')
  const head = clean.toLowerCase()
  const decision = head.startsWith('keep') ? 'keep' : head.startsWith('update') ? 'update' : 'drop'
  const rest = clean.replace(/^(keep|update|drop)\s*[:：—-]?\s*/i, '').trim()
  if (decision === 'update') {
    const basis = parseBasis(rest, { at: Date.now() })
    return basis ? { decision, basis } : { decision: 'unsure' }
  }
  if (decision === 'drop') return { decision, why: rest.slice(0, 200) || '依据已经变了' }
  return { decision }
}
