/**
 * 整理预算：自动折叠不能把记忆库压成全是摘要。
 *
 * - 可见整理页占比 > warn（和健康体检一致，默认 50%）时，暂停自动腾位与自动巩固；
 * - 同范围（全局或同一个工作区）里把多条可见整理页合成一条，降低整理页占比；
 * - 旧版混范围摘要的自动拆回用 src/unfold.js 的候选判断。
 */
import { HEALTH } from './health.js'
import { isActive, isVisible, memoryStats, strengthOf, subjectOf, truncate } from './memory.js'
import { pageScope, scopeKeyOf } from './scope.js'

export const FOLD_BUDGET = {
  warn: HEALTH.foldWarn,
  /** 一次最多把几条整理页合成一条 */
  maxPerRun: 6,
  /** 同范围至少几条整理页才值得合并 */
  minGroup: 2,
  /** 一个回合内最多合并几组，防止异常数据把回合拖死 */
  maxRoundsPerRun: 2,
  minVisibleFolds: 20,
  cooldownMs: 24 * 60 * 60 * 1000,
  lineChars: 60,
  maxLines: 6,
  /** 「工作记录」类整理页默认保留天数；0 表示不按时间归档 */
  digestRetainDays: 60,
}

const DAY_MS = 24 * 60 * 60 * 1000
const WORKLOG_TAG = '工作记录'

/** 可见整理页占可见页的比例；已忘掉 / 被压掉的整理页不进分子。 */
export function foldShare(state) {
  const stats = memoryStats(state)
  return stats.visible ? (stats.folded ?? 0) / stats.visible : 0
}

/** 占比超过阈值（默认 > 50%）：自动折叠类操作应该让路。 */
export function foldBudgetExceeded(state, options = {}) {
  const warn = Number.isFinite(Number(options.warn)) ? Number(options.warn) : FOLD_BUDGET.warn
  return foldShare(state) > warn
}

/**
 * 挑一组同范围的整理页再合并：组越大越优先，同组里越冷越靠前。
 * 不同范围绝不混进同一条摘要。
 * @returns {{ key: string, pages: object[] } | null}
 */
export function pickFoldMerge(state, nowMs = Date.now(), options = {}) {
  const cfg = { ...FOLD_BUDGET, ...options }
  const buckets = new Map()
  for (const page of Object.values(state?.pages ?? {})) {
    if (!isActive(page) || page.kind !== 'fold') continue
    if (page.salience === 1 || page.pinned) continue
    if (protectFold(page) || strengthOf(page, nowMs) >= 0.5) continue
    // 来源树中已有一层摘要，就是二代或更深；含环或来源失踪时也不再压缩。
    if (page.sources?.some(path => {
      const source = state.pages[path]
      return !source || source.kind === 'fold' || source.source === 'digest' || source.sources?.length
    })) continue
    // 工作记录单独分组，避免合并后把非工作记录也按保留期归档。
    const key = `${scopeKeyOf(pageScope(page, state.pages))}|${subjectOf(page)}|${isWorklogFold(page) ? 'work' : 'other'}`
    const list = buckets.get(key) ?? []
    list.push(page)
    buckets.set(key, list)
  }
  const groups = [...buckets.entries()]
    .filter(([, pages]) => pages.length >= Math.max(2, Number(cfg.minGroup) || 2))
    .map(([key, pages]) => ({
      key: key.split('|')[0],
      subject: key.split('|')[1],
      work: isWorklogFold(pages[0]),
      pages: pages.sort((a, b) => {
        const left = strengthOf(a, nowMs)
        const right = strengthOf(b, nowMs)
        if (left !== right) return left - right
        return (Date.parse(a.updatedAt ?? a.at ?? '') || 0) - (Date.parse(b.updatedAt ?? b.at ?? '') || 0)
      }),
    }))
    .sort((a, b) => Number(b.work) - Number(a.work) || b.pages.length - a.pages.length || a.key.localeCompare(b.key))
  const group = groups[0]
  if (!group) return null
  return { key: group.key, subject: group.subject, pages: group.pages.slice(0, Math.max(2, Number(cfg.maxPerRun) || 2)) }
}

/** 不调模型的确定性合并：把各条整理页的内容行去掉前缀、去重、截短后拼起来。 */
export function foldMergeLines(pages, options = {}) {
  const cfg = { ...FOLD_BUDGET, ...options }
  const lines = []
  const push = (raw) => {
    let text = String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/^(?:[-*•]|\d+[.、)])\s*/, '')
    if (!text) return
    text = truncate(text, cfg.lineChars)
    if (text.length < 2 || lines.includes(text)) return
    lines.push(text)
  }
  const rows = (pages ?? []).map(page => {
    const content = String(page.content ?? '').trim()
    const raw = content ? content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : []
    return raw.length ? raw : [`${page.title ?? page.path}：${page.gist ?? ''}`]
  })
  // 轮流取各页的一行，避免首个来源独占全部摘要行。
  for (let i = 0; lines.length < cfg.maxLines && rows.some(row => i < row.length); i++) {
    for (const row of rows) if (i < row.length) push(row[i])
  }
  return lines.slice(0, cfg.maxLines)
}

function protectFold(page) {
  return subjectOf(page) === 'user' || (page.tags ?? []).some(tag => /偏好|约定|边界|习惯|preference|agreement/i.test(tag))
}

/** 是不是「工作记录」类整理页（自动生成的工作记录摘要）。 */
export function isWorklogFold(page) {
  return page?.kind === 'fold'
    && (page.tags ?? []).some((tag) => String(tag).trim() === WORKLOG_TAG)
}

/** 超过保留期的可见工作记录整理页；固定 / 常驻的不动，0 天表示不按时间归档。 */
export function pickExpiredWorklogFolds(state, nowMs = Date.now(), options = {}) {
  const cfg = { ...FOLD_BUDGET, ...options }
  const retainDays = Number(cfg.digestRetainDays)
  if (!(retainDays > 0)) return []
  const expired = []
  for (const page of Object.values(state?.pages ?? {})) {
    if (!isVisible(page) || !isWorklogFold(page)) continue
    if (page.pinned || page.salience === 1 || protectFold(page)) continue
    const anchor = Date.parse(page.updatedAt ?? page.at ?? '')
    if (!Number.isFinite(anchor)) continue
    if (nowMs - anchor < retainDays * DAY_MS) continue
    expired.push(page)
  }
  return expired
    .sort((a, b) => (Date.parse(a.updatedAt ?? a.at ?? '') || 0) - (Date.parse(b.updatedAt ?? b.at ?? '') || 0))
    .slice(0, Math.max(1, Number(options.maxPerRun) || 10))
}
