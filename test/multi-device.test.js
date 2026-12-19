/**
 * 多设备汇总：不同设备各写各的 journal/<deviceId>/*.jsonl，读的时候全部扫进来，
 * 按 id 去重、按 (at, id) 全局排序后重放进同一个 state。
 */
import assert from 'node:assert/strict'
import { appendEvent, makeEvent, scanEvents } from '../src/journal.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { fold } from '../src/replay.js'
import { loadState, saveState } from '../src/store.js'

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'personality-multi-device-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const at = (minute, second = 0) => new Date(Date.UTC(2026, 11, 19, 8, minute, second))
const event = (kind, device, minute, payload = {}) => makeEvent(kind, device, payload, at(minute))

test('multi-device：两台设备的人格/心情/关系/页/观察/召回/情节汇总成一份 state，缓存能发现新设备', (t) => {
  const dir = tmp(t)
  const seed = event('seed', 'dev-a', 1, { name: '阿鱼', gender: '女', userCall: '老大' })
  const affectA = event('affect', 'dev-a', 2, { signal: { v: 0.2, e: 0.1, t: 0.0 }, role: 'user', why: ['praise'] })
  const affectB = event('affect', 'dev-b', 3, { signal: { v: 0.1, e: 0.1, t: -0.1 }, role: 'user', why: ['chat'] })
  const growth = event('growth', 'dev-a', 4, { axis: 'warmth', delta: 0.03, gist: '更亲近了一点' })
  const shift = event('shift', 'dev-b', 5, { axis: 'rigor', delta: 0.02, gist: '约定以后先验证', evidence: '先验证再交付' })
  const bond = event('bond', 'dev-a', 6, { action: 'up', why: '一起扛过了一件事', gist: '走近一步' })
  const pageA = event('page', 'dev-a', 7, { path: 'projects/a', title: '项目 A', content: 'A 的正文', tags: ['project'], links: ['projects/b'] })
  const pageB = event('page', 'dev-b', 8, { path: 'projects/b', title: '项目 B', content: 'B 的正文', tags: ['project'] })
  const recall = event('recall', 'dev-b', 9, { path: 'projects/a', via: 'tool' })
  const observation = event('observation', 'dev-b', 10, { key: '作息', value: '晚睡', evidence: '又熬到两点', confidence: 0.8 })
  const episode = event('episode', 'dev-a', 11, {
    episodeId: 'ep-1',
    startAt: at(2).toISOString(),
    endAt: at(5).toISOString(),
    title: '聊项目 A',
    gist: '确定了下周计划',
    terms: ['项目A', '计划'],
    messageIds: ['m1', 'm2'],
    mood: { v: 0.15, e: 0.1, t: 0 },
    turns: 2,
  })
  const message = event('message', 'dev-b', 12, { role: 'user', text: '对话原话', session: 's1' })
  const milestone = event('milestone', 'dev-a', 13, { label: '第一次一起交付', gist: '记得' })
  const all = [seed, affectA, affectB, growth, shift, bond, pageA, pageB, recall, observation, episode, message, milestone]

  // 乱序追加：先写晚的 dev-b，再写早的 dev-a；同一事件再往另一个目录写一份测试去重
  for (const item of [milestone, episode, observation, recall, pageB, affectB, shift, message]) {
    appendEvent(dir, item.id.startsWith('dev-b-') ? 'dev-b' : 'dev-a', item)
  }
  for (const item of [seed, affectA, growth, bond, pageA]) appendEvent(dir, 'dev-a', item)
  appendEvent(dir, 'dev-b', pageA) // 同一个 id 重复到达

  const { events, stats } = scanEvents(dir)
  assert.equal(stats.files, 2)
  assert.equal(stats.lines, all.length + 1)
  assert.equal(events.length, all.length)
  for (let i = 1; i < events.length; i += 1) {
    const prev = events[i - 1]
    const next = events[i]
    assert.ok(Date.parse(prev.at) < Date.parse(next.at) || (prev.at === next.at && prev.id <= next.id))
  }

  const { state } = fold(events)
  // 人格 / 心情 / 关系：两个设备的事件都累加进同一状态
  assert.equal(state.profile.name, '阿鱼')
  assert.equal(state.stats.userTurns, 2)
  assert.ok(Number.isFinite(state.mood.v) && Number.isFinite(state.mood.e) && Number.isFinite(state.mood.t))
  assert.ok(state.traits.warmth.v > 0.5)
  assert.ok(state.traits.rigor.v > 0.5)
  assert.equal(state.bond.level, 1)
  assert.equal(state.shifts.at(-1).gist, '约定以后先验证')
  assert.ok(state.milestones.some((m) => m.label === '第一次一起交付'))
  // 记忆页 / 观察：不同设备写的都在
  assert.equal(state.pages['projects/a'].content, 'A 的正文')
  assert.equal(state.pages['projects/b'].title, '项目 B')
  assert.equal(state.observations['作息'].value, '晚睡')
  // 在 dev-b 上召回 dev-a 记的页，召回次数记到同一页上
  assert.equal(state.pages['projects/a'].recallCount, 1)
  assert.equal(state.pages['projects/a'].lastRecallVia, 'tool')
  // 情节摘要在；对话原文只进 journal，不塞进 state
  assert.equal(state.episodes['ep-1'].title, '聊项目 A')
  assert.deepEqual(state.episodes['ep-1'].messageIds, ['m1', 'm2'])
  assert.equal(state.messages, undefined)
  // 工作记录是 view/worklog 的 Markdown 投影，不在 state 里
  assert.equal(state.worklog, undefined)

  // state.json 缓存会因另一台设备的新 journal 而重建
  const first = loadState(dir)
  assert.equal(first.cached, false)
  assert.equal(first.state.stats.events, all.length)
  saveState(dir, first.state, first.scan)
  assert.equal(loadState(dir).cached, true)

  appendEvent(dir, 'dev-b', event('page', 'dev-b', 20, { path: 'projects/c', title: '项目 C', content: 'B 设备后来补的' }))
  const after = loadState(dir)
  assert.equal(after.cached, false)
  assert.equal(after.rebuilt, true)
  assert.equal(after.state.pages['projects/c'].title, '项目 C')
  assert.equal(after.state.pages['projects/a'].content, 'A 的正文')
})

test('multi-device：折叠/遗忘按全局时间生效；遗忘后新 page 会复活，召回不再计入被遗忘的页', (t) => {
  const dir = tmp(t)
  appendEvent(dir, 'dev-a', event('seed', 'dev-a', 1, { name: '阿鱼' }))
  appendEvent(dir, 'dev-a', event('page', 'dev-a', 2, { path: 'notes/a', title: 'A', content: 'A' }))
  appendEvent(dir, 'dev-b', event('page', 'dev-b', 3, { path: 'notes/b', title: 'B', content: 'B' }))
  appendEvent(dir, 'dev-b', event('page', 'dev-b', 4, { path: 'notes/c', title: 'C', content: 'C' }))
  appendEvent(dir, 'dev-a', event('fold', 'dev-a', 5, { into: 'notes/a', from: ['notes/b', 'notes/c'], title: '合集', content: '合起来的 A/B/C' }))

  let state = fold(scanEvents(dir).events).state
  assert.equal(state.pages['notes/a'].kind, 'fold')
  assert.deepEqual(state.pages['notes/a'].sources, ['notes/b', 'notes/c'])
  assert.equal(state.pages['notes/b'].supersededBy, 'notes/a')
  assert.equal(state.pages['notes/c'].supersededBy, 'notes/a')

  // 另一台设备紧接着遗忘被折叠的旧页
  appendEvent(dir, 'dev-b', event('forget', 'dev-b', 6, { path: 'notes/b', why: '用户要求忘掉' }))
  state = fold(scanEvents(dir).events).state
  assert.equal(Date.parse(state.pages['notes/b'].forgottenAt), at(6).getTime())
  assert.ok(state.pages['notes/a'].sources.includes('notes/b'), '汇总页的 sources 是那次 fold 时记下的')

  // 遗忘之后对它的召回不计入
  appendEvent(dir, 'dev-a', event('recall', 'dev-a', 7, { path: 'notes/b', via: 'tool' }))
  state = fold(scanEvents(dir).events).state
  assert.equal(state.pages['notes/b'].recallCount, 0)

  // 但事件流是后写覆盖：之后又有一条 page 写同一路径，会清掉 forgottenAt；
  // supersededBy 是 page 处理里保留的旧值，所以它复活但仍标着被折叠到 A。
  appendEvent(dir, 'dev-a', event('page', 'dev-a', 8, { path: 'notes/b', title: 'B 新', content: '后来又补的内容' }))
  state = fold(scanEvents(dir).events).state
  assert.equal(state.pages['notes/b'].forgottenAt, null)
  assert.equal(state.pages['notes/b'].content, '后来又补的内容')
  assert.equal(state.pages['notes/b'].supersededBy, 'notes/a')
})
