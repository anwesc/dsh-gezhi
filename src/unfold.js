/**
 * 拆回旧摘要：记忆分工作区/全局之前折叠出来的摘要，来源混了多个范围（甚至全局 + 工作区），
 * 当时没有 scope 字段，读取时会被兜底当成全局、常驻每个项目的索引。
 *
 * 这里只找“生效范围是 global、但还能恢复的来源分属多个范围”的折叠页——这是旧数据的遗留，
 * 新版本按范围分桶后不可能再折出这种页。真正的全局摘要（来源都在全局）不会被选中。
 */
import { makeEvent } from './journal.js'
import { pageScope, scopeKeyOf } from './scope.js'

const UNFOLD_WHY = '旧摘要混合了多个记忆范围，拆回来源'

/** 一条摘要现在还能恢复哪些来源（没被忘、且仍指向这条摘要）。 */
export function unfoldableSources(page, pages) {
  const out = []
  for (const path of page?.sources ?? []) {
    const source = pages?.[path]
    if (!source || source.forgottenAt || source.supersededBy !== page.path) continue
    out.push({ path, scope: scopeKeyOf(pageScope(source, pages)) })
  }
  return out
}

/** 找出该拆的旧摘要：生效范围 global、未遗忘、未置顶，仍有来源且来源跨了多个范围。 */
export function unfoldCandidates(state) {
  const pages = state?.pages ?? {}
  const out = []
  for (const page of Object.values(pages)) {
    if (!page || page.kind !== 'fold' || page.forgottenAt || page.pinned) continue
    if (pageScope(page, pages).scope !== 'global') continue
    const restorable = unfoldableSources(page, pages)
    const scopes = [...new Set(restorable.map((item) => item.scope))]
    if (restorable.length && scopes.length > 1) out.push({ path: page.path, sources: restorable, scopes })
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** 给一条候选拼 unfold 事件；from 是这次真正会解除的来源，留给人看。 */
export function buildUnfoldEvent(candidate, deviceId, date = new Date()) {
  return makeEvent(
    'unfold',
    deviceId,
    { path: candidate.path, from: candidate.sources.map((item) => item.path), why: UNFOLD_WHY },
    date,
  )
}
