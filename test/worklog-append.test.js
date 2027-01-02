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

test('worklog-append v2：跨设备分段保留早期摘要和最近详情，旧事件维持原裁剪行为', () => {
  const limits = { maxContentChars: 220, keepChars: 118 }
  const events = Array.from({ length: 90 }, (_, i) => makeEvent('worklog-append', i % 2 ? 'a' : 'b', {
    ...pageMeta, worklogVersion: 2, append: `- 08:00 改 module-${i}.js；跑 npm test`, limits,
  }, at(i)))
  const before = JSON.stringify(events)
  const content = fold(events).state.pages[path].content
  assert.ok(content.length <= limits.maxContentChars)
  assert.match(content, /^早期摘要：08:00 改 module-0\.js/)
  assert.equal(content.match(/中期摘要：/g)?.length, 1)
  assert.ok(content.endsWith(events.at(-1).append))
  assert.equal(fold(events).state.pages[path].content, content)
  assert.equal(JSON.stringify(events), before)
  assert.match(fold(events.map(e => ({ ...e, worklogVersion: undefined }))).state.pages[path].content, /^…\n/)
})

test('工作记录 v2：极小上限和超长单行均不越界，新旧交接不改变短记录', () => {
  assert.equal(mergeWorklog('…\n旧页', '新记录', limits, 2), '…\n旧页\n新记录')
  for (const maxContentChars of [1, 9, 20, 36, 85, 200, 2400]) {
    let text = '…\n- 08:00 旧页'
    for (const line of ['长'.repeat(3000), ...Array(60).fill('- 09:00 改 a.js')]) {
      text = mergeWorklog(text, line, { maxContentChars, keepChars: maxContentChars }, 2)
      assert.ok(text.length <= maxContentChars)
    }
  }
})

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
