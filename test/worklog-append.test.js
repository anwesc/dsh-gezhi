/**
 * 工作记录增量事件：只追加本轮片段，重放时按顺序叠成 state.pages[path]。
 * 旧的整页 page 事件必须继续按原样重放。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { makeEvent } from '../src/journal.js'
import { fold } from '../src/replay.js'
import { WORKLOG, mergeWorklog } from '../src/worklog.js'

const at = (minute) => new Date(Date.UTC(2026, 11, 19, 8, minute))
const path = 'worklog/2026-12-19/dsh-personality'
const limits = { maxContentChars: 2400, keepChars: 1800 }
const pageMeta = { path, title: '12-19 · dsh-personality', tags: ['工作记录'], salience: 3 }

test('worklog-append：增量与旧 page 整页重放得到同一页，跨设备追加都保留', () => {
  const appends = [
    makeEvent(
      'worklog-append',
      'dev-a',
      { ...pageMeta, append: '- 09:00 改 a.js', gist: '1 步：改 a.js', limits },
      at(1),
    ),
    makeEvent('recall', 'dev-b', { path, via: 'tool' }, at(2)),
    makeEvent(
      'worklog-append',
      'dev-b',
      { ...pageMeta, append: '- 09:05 改 b.js', gist: '1 步：改 b.js', limits },
      at(3),
    ),
    makeEvent(
      'worklog-append',
      'dev-a',
      { ...pageMeta, append: '- 09:10 跑 npm test', gist: '1 步：跑 npm test', limits },
      at(4),
    ),
  ]
  const incremental = fold(appends)
  assert.equal(incremental.diagnostics.skipped, 0)
  const page = incremental.state.pages[path]
  assert.equal(page.content, '- 09:00 改 a.js\n- 09:05 改 b.js\n- 09:10 跑 npm test')
  assert.equal(page.title, pageMeta.title)
  assert.deepEqual(page.tags, ['工作记录'])
  assert.equal(page.salience, 3)
  assert.equal(page.gist, '1 步：跑 npm test')
  assert.equal(page.recallCount, 1, '中间发生的召回要保留在汇总页上')
  assert.equal(page.at, appends[0].at)
  assert.equal(page.updatedAt, appends[3].at)

  // 旧格式：每一轮都重抄整页快照。重放结果应与新格式完全一致。
  const legacyEvents = [
    makeEvent('page', 'dev-a', { ...pageMeta, content: '- 09:00 改 a.js', gist: '1 步：改 a.js' }, at(1)),
    makeEvent('recall', 'dev-b', { path, via: 'tool' }, at(2)),
    makeEvent('page', 'dev-b', { ...pageMeta, content: '- 09:00 改 a.js\n- 09:05 改 b.js', gist: '1 步：改 b.js' }, at(3)),
    makeEvent(
      'page',
      'dev-a',
      { ...pageMeta, content: '- 09:00 改 a.js\n- 09:05 改 b.js\n- 09:10 跑 npm test', gist: '1 步：跑 npm test' },
      at(4),
    ),
  ]
  const legacy = fold(legacyEvents).state.pages[path]
  assert.equal(legacy.content, page.content)
  assert.deepEqual(page, legacy)
})

test('worklog-append：写入时的裁剪参数决定重放结果，同一批事件重复折叠稳定', () => {
  const custom = { maxContentChars: 70, keepChars: 40 }
  const segments = Array.from({ length: 8 }, (_, i) => `- 09:0${i} 改 module-${i}.js`)
  const events = segments.map((append, i) =>
    makeEvent(
      'worklog-append',
      i % 2 === 0 ? 'dev-a' : 'dev-b',
      { ...pageMeta, append, gist: `1 步：${append.slice(8)}`, limits: custom },
      at(i + 1),
    ),
  )

  let expected = ''
  for (const segment of segments) expected = mergeWorklog(expected, segment, custom)
  assert.ok(expected.startsWith('…\n'), '裁剪后应保留省略标记')
  assert.ok(expected.length <= custom.maxContentChars)
  assert.match(expected, /module-7\.js$/)

  const first = fold(events).state.pages[path]
  assert.equal(first.content, expected)
  assert.ok(first.content.length <= custom.maxContentChars)
  const second = fold(events).state.pages[path]
  assert.equal(second.content, first.content)
})

test('worklog-append：升级后第一条增量接着旧整页快照继续叠加', () => {
  const legacy = makeEvent('page', 'dev-a', { ...pageMeta, content: '…\n- 08:00 旧记录' }, at(1))
  const append = makeEvent(
    'worklog-append',
    'dev-b',
    { ...pageMeta, append: '- 09:00 新记录', gist: '1 步：新记录', limits },
    at(2),
  )
  const page = fold([legacy, append]).state.pages[path]
  assert.equal(page.content, '…\n- 08:00 旧记录\n- 09:00 新记录')
  assert.equal(page.gist, '1 步：新记录')
  assert.equal(page.at, legacy.at)
  assert.equal(page.updatedAt, append.at)
})

test('worklog-append：缺 append 的事件被跳过，缺失或非法的 limits 回退默认上限', () => {
  const invalid = makeEvent('worklog-append', 'dev-a', { ...pageMeta }, at(1))
  const broken = fold([invalid])
  assert.equal(broken.diagnostics.skipped, 1)
  assert.equal(broken.state.pages[path], undefined)

  const huge = Array.from({ length: 500 }, (_, i) => `- 09:00 第 ${i} 步`).join('\n')
  const fallbackPath = 'worklog/2026-12-19/huge'
  const fallback = fold([
    makeEvent(
      'worklog-append',
      'dev-a',
      { path: fallbackPath, append: huge, limits: { maxContentChars: -1, keepChars: 'x' } },
      at(1),
    ),
  ]).state.pages[fallbackPath]
  assert.ok(fallback.content.startsWith('…\n'))
  assert.ok(fallback.content.length <= WORKLOG.maxContentChars)
  assert.ok(fallback.content.includes('第 499 步'))
})
