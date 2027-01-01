import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DISTILL,
  buildDistillPrompt,
  buildFoldDraft,
  canRun,
  dayKey,
  distillPath,
  distillTitle,
  nextCounter,
  parseDistill,
  pickCandidates,
} from '../src/distill.js'

const NOW = new Date('2026-12-01T12:00:00+08:00').getTime()
const DAY = 24 * 60 * 60 * 1000

function at(daysAgo) {
  return new Date(NOW - daysAgo * DAY).toISOString()
}

function page(path, { daysAgo = 40, salience = 2, pinned = false, tags = ['项目'], kind = 'page', source } = {}) {
  return {
    path,
    title: path,
    content: `${path} 的正文`,
    gist: `${path} 的一句话`,
    tags,
    salience,
    pinned,
    kind,
    source,
    at: at(daysAgo),
    updatedAt: at(daysAgo),
  }
}

function stateOf(...pages) {
  return { pages: Object.fromEntries(pages.map((item) => [item.path, item])) }
}

test('pickCandidates：只要够旧、够冷、不是摘要', () => {
  const state = stateOf(
    page('a/old'),
    page('a/old2', { daysAgo: 60 }),
    page('a/fresh', { daysAgo: 2 }),
    page('a/forever', { salience: 1 }),
    page('a/pinned', { pinned: true }),
    page('digest/x', { kind: 'fold' }),
  )
  const picked = pickCandidates(state, NOW, { minAgeDays: 14, maxPerRun: 10 })
  assert.deepEqual(
    picked.map((item) => item.path),
    ['a/old2', 'a/old'],
  )
})

test('pickCandidates：一次最多压 maxPerRun 条', () => {
  const state = stateOf(page('a/1'), page('a/2'), page('a/3'), page('a/4'), page('a/5'))
  assert.equal(pickCandidates(state, NOW, { maxPerRun: 3 }).length, 3)
})

test('canRun / nextCounter：一天两次就停，换天清零', () => {
  assert.equal(canRun(null, NOW, { maxPerDay: 2 }).ok, true)
  const once = nextCounter(null, NOW)
  assert.equal(once.count, 1)
  assert.equal(canRun(once, NOW, { maxPerDay: 2 }).ok, true)
  const twice = nextCounter(once, NOW)
  assert.equal(canRun(twice, NOW, { maxPerDay: 2 }).ok, false)
  assert.equal(canRun(twice, NOW, { maxPerDay: 0 }).ok, false)
  const nextDay = new Date(NOW + DAY).getTime()
  assert.equal(canRun(twice, nextDay, { maxPerDay: 2 }).ok, true)
  assert.equal(dayKey(NOW), '2026-12-01')
})

test('buildDistillPrompt：只让它改写，不给它决定权', () => {
  const pages = [page('a/one'), page('a/two')]
  const { system, user } = buildDistillPrompt(pages, DISTILL)
  assert.match(system, /只保留现在仍然成立的事实/)
  assert.match(system, /不要解释/)
  assert.match(user, /\[a\/one\]/)
  assert.match(user, /现有记忆/)
})

test('parseDistill：去掉符号、去重、限行数', () => {
  const lines = parseDistill('- 第一条\n* 第二条\n- 第一条\n\n1. 第三条\n# 标题', { maxLines: 5 })
  assert.deepEqual(lines, ['第一条', '第二条', '第三条'])
  assert.equal(parseDistill('- 第一\n- 第二\n- 第三\n- 第四', { maxLines: 3 }).length, 3)
  // 单字行不算内容
  assert.deepEqual(parseDistill('- 好\n- 可以'), ['可以'])
})

test('buildFoldDraft：一条 fold 事件，把原条目挂到摘要页下面', () => {
  const pages = [page('a/one'), page('a/two')]
  const state = stateOf(...pages)
  const draft = buildFoldDraft(state, pages, ['第一条', '第二条'], NOW)
  assert.equal(draft.kind, 'fold')
  assert.match(draft.into, /^digest\//)
  assert.deepEqual(draft.from, ['a/one', 'a/two'])
  assert.equal(draft.source, 'digest')
  assert.equal(draft.content, '- 第一条\n- 第二条')
  assert.equal(draft.gist, '第一条')
  assert.equal(distillTitle(pages), '项目·早期记忆（2 条）')
  assert.equal(distillPath(state, pages, NOW), draft.into)
})

test('distill: self/user 分桶，失效页不进候选，混合主体不能合并', () => {
  const self = { ...page('self/a'), subject: 'self' }
  const user = { ...page('user/a'), subject: 'user' }
  const invalid = { ...page('self/b'), subject: 'self', invalidAt: at(1) }
  const state = stateOf(self, user, invalid)
  const picked = pickCandidates(state, NOW, { maxPerRun: 10 })
  assert.ok(!picked.some((item) => item.path === 'self/b'), '已失效的页不再参与蒸馏')
  assert.ok(!(picked.some((item) => item.subject === 'user') && picked.some((item) => item.subject !== 'user')), '一次只整理同一边')
  assert.throws(() => buildFoldDraft(state, [self, user], ['- 要点'], NOW), /不同主体/)
  assert.equal(buildFoldDraft(state, [user], ['- 要点'], NOW).subject, 'user')
})
