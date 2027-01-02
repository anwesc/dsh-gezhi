import test from 'node:test'
import assert from 'node:assert/strict'

import {
  FOLD_BUDGET, foldBudgetExceeded, foldMergeLines, foldShare, isWorklogFold,
  pickExpiredWorklogFolds, pickFoldMerge,
} from '../src/foldBudget.js'

const NOW = new Date('2026-12-29T12:00:00+08:00').getTime()
const WS_A = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const WS_B = 'bbbbbbbbbbbbbbbbbbbbbbbb'

const fold = (path, workspace, extra = {}) => ({
  path,
  kind: 'fold',
  title: `摘要 ${path}`,
  content: `- ${path} 的要点一\n- ${path} 的要点二`,
  gist: `${path} 的要点一`,
  tags: ['工作记录'],
  salience: 2,
  updatedAt: '2026-11-01T10:00:00+08:00',
  scope: 'workspace',
  workspace,
  ...extra,
})
const normal = (path, extra = {}) => ({
  path,
  title: `普通 ${path}`,
  content: `${path} 的正文`,
  gist: '',
  tags: [],
  salience: 2,
  updatedAt: '2026-12-20T10:00:00+08:00',
  ...extra,
})
const stateWith = (pages) => ({ pages: Object.fromEntries(pages.map((page) => [page.path, page])) })

test('foldBudget: 旧来源树只允许一代自动再合并，二代、缺页和循环不参与', () => {
  const state = stateWith([
    normal('raw', { supersededBy: 'old' }),
    fold('old', WS_A, { sources: ['raw'], supersededBy: 'second' }),
    fold('second', WS_A, { sources: ['old'] }),
    fold('missing', WS_A, { sources: ['unknown'] }),
    fold('cycle', WS_A, { sources: ['cycle'] }),
    fold('first', WS_A, { sources: ['raw'] }), fold('legacy', WS_A),
  ])
  assert.deepEqual(pickFoldMerge(state, NOW).pages.map(p => p.path), ['first', 'legacy'])
})

test('foldBudget: 占比只看可见整理页，超阈值才闸住自动折叠', () => {
  const state = stateWith([
    fold('digest/a1', WS_A),
    fold('digest/a2', WS_A),
    normal('notes/n1', { scope: 'global', workspace: null }),
  ])
  assert.equal(foldShare(state), 2 / 3)
  assert.equal(foldBudgetExceeded(state), true)

  state.pages['digest/a2'].forgottenAt = '2026-12-01T10:00:00+08:00'
  assert.equal(foldShare(state), 1 / 2)
  assert.equal(foldBudgetExceeded(state), false, '已忘掉的整理页不算，50% 刚好不超')

  assert.equal(foldBudgetExceeded(state, { warn: 0.4 }), true)
  assert.equal(foldBudgetExceeded({ pages: {} }), false)
})

test('foldBudget: 只合并同一范围的整理页，优先最大组', () => {
  const state = stateWith([
    fold('digest/a1', WS_A),
    fold('digest/a2', WS_A),
    fold('digest/a3', WS_A),
    fold('digest/b1', WS_B),
    normal('notes/n1', { scope: 'global', workspace: null }),
  ])
  const picked = pickFoldMerge(state, NOW)
  assert.equal(picked.key, `workspace:${WS_A}`)
  assert.deepEqual(picked.pages.map((page) => page.path).sort(), ['digest/a1', 'digest/a2', 'digest/a3'])
  assert.ok(!picked.pages.some((page) => page.path === 'digest/b1'), '不跨范围合并')

  // 已固定或 salience 1 的整理页不自动合并
  state.pages['digest/a2'].pinned = true
  state.pages['digest/a3'].salience = 1
  assert.equal(pickFoldMerge(state, NOW), null)
})

test('foldBudget: 工作摘要优先，不混入其它标签组，保护偏好、约定和关于用户的页', () => {
  const state = stateWith([
    fold('digest/first', WS_A), fold('digest/second', WS_A),
    ...['偏好', '约定', '项目', '项目', '项目'].map((tag, i) => fold(`digest/item${i}`, WS_A, { tags: [tag] })),
    fold('digest/preference', WS_A, { tags: ['工作记录', '个人偏好'] }),
    fold('digest/user', WS_A, { subject: 'user' }),
  ])
  assert.deepEqual(pickFoldMerge(state, NOW).pages.map(p => p.path), ['digest/first', 'digest/second'])
  assert.deepEqual(pickExpiredWorklogFolds(state, NOW, { digestRetainDays: 1 }).map(p => p.path), ['digest/first', 'digest/second'])
})

test('foldBudget: 规则合并保留各页内容行、去重并截断，不依赖模型', () => {
  const pages = [
    fold('digest/a1', WS_A, { content: '- 约定一：先跑测试\n- 约定二：提交前检查' }),
    fold('digest/a2', WS_A, { content: '- 约定二：提交前检查\n- 约定三：别自动推送' }),
  ]
  const lines = foldMergeLines(pages)
  assert.deepEqual(lines, ['约定一：先跑测试', '约定二：提交前检查', '约定三：别自动推送'])
  assert.equal(FOLD_BUDGET.maxLines, 6)

  const fallback = foldMergeLines([fold('digest/x', WS_A, { content: '', gist: '只有要点' })])
  assert.deepEqual(fallback, ['摘要 digest/x：只有要点'])
})

test('foldBudget: 超过保留期的工作记录整理页才会被归档，固定/常驻/别的标签不动', () => {
  const old = '2026-10-01T10:00:00+08:00'
  const recent = '2026-12-20T10:00:00+08:00'
  const pages = [
    fold('digest/old-worklog', WS_A, { tags: ['工作记录'], updatedAt: old }),
    fold('digest/recent-worklog', WS_A, { tags: ['工作记录'], updatedAt: recent }),
    fold('digest/pinned-worklog', WS_A, { tags: ['工作记录'], updatedAt: old, pinned: true }),
    fold('digest/fixed-worklog', WS_A, { tags: ['工作记录'], updatedAt: old, salience: 1 }),
    fold('digest/old-project', WS_A, { tags: ['项目'], updatedAt: old }),
  ]
  const state = stateWith(pages)
  assert.equal(isWorklogFold(state.pages['digest/old-worklog']), true)
  assert.equal(isWorklogFold(state.pages['digest/old-project']), false)
  assert.deepEqual(
    pickExpiredWorklogFolds(state, NOW, { digestRetainDays: 60 }).map((page) => page.path),
    ['digest/old-worklog'],
  )
  assert.deepEqual(pickExpiredWorklogFolds(state, NOW, { digestRetainDays: 0 }), [], '0 表示不按时间归档')
  assert.deepEqual(pickExpiredWorklogFolds(state, NOW, { digestRetainDays: 90 }), [], '90 天时还不算过期')
})
