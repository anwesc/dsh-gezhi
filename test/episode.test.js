import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EPISODE,
  buildEpisode,
  createEpisodeBuffer,
  elapsedLabel,
  episodeId,
  episodeLine,
  episodeRecallLine,
  findEpisodes,
  loopLine,
  openLoops,
  overlapRatio,
  shouldBreak,
  topTerms,
} from '../src/episode.js'
import { fold } from '../src/replay.js'

const t0 = Date.parse('2026-12-01T10:00:00.000Z')
const at = (minutes) => t0 + minutes * 60_000

test('情节按项目切段，同秒同前缀会话重放不覆盖，旧情节只认原会话', () => {
  const buf = createEpisodeBuffer({ minMessages: 1, gapMinutes: 0 })
  const msg = { role: 'user', atMs: t0, text: '记忆索引如何重建？' }
  buf.record('session-a', { ...msg, id: 'a', project: 'p' })
  const first = buf.record('session-a', { ...msg, id: 'b', project: 'q' })
  buf.record('session-b', { ...msg, id: 'c', project: 'p' })
  const episodes = [first, ...buf.flushAll(at(1))]
  assert.equal(episodes.length, 3)
  const events = episodes.map(({ id, ...data }, i) => ({ ...data, episodeId: id, kind: 'episode', id: `event-${i}`, at: data.endAt }))
  const { state } = fold(events)
  assert.equal(Object.keys(state.episodes).length, 3)
  state.episodes.legacy = { ...first, id: 'legacy', project: undefined }
  const ids = scope => findEpisodes(state, msg.text, { scope, limit: 10, nowMs: at(2) }).map(e => e.id)
  assert.equal(ids({ project: 'p', session: 'session-c' }).length, 2)
  assert.deepEqual(ids({ session: 'session-a' }), ['legacy'])
  assert.deepEqual(ids({ project: 'x', session: 'session-c' }), [])
})

test('其他项目的跟进不能关闭当前项目的未完成事项', () => {
  const open = { id: 'a', project: 'p', startAt: new Date(at(-90)).toISOString(), title: '索引待定', terms: ['索引'] }
  const reply = { ...open, id: 'b', project: 'q', startAt: new Date(at(-60)).toISOString(), title: '索引已完成' }
  const state = { episodes: { open, reply } }
  const options = { scope: { project: 'p' }, nowMs: t0 }
  assert.deepEqual(openLoops(state, options), [open])
  reply.project = 'p'
  assert.deepEqual(openLoops(state, options), [])
})

test('overlapRatio 用较小集合做分母，短消息不吃亏', () => {
  assert.equal(overlapRatio(['a', 'b'], ['a', 'b', 'c', 'd']), 1)
  assert.equal(overlapRatio(['a', 'b'], ['c', 'd']), 0)
  assert.equal(overlapRatio(['a', 'b', 'c'], ['a', 'b', 'd']), 2 / 3)
  assert.equal(overlapRatio([], ['a']), 0)
})

test('shouldBreak：时间、话题、段长三种断法', () => {
  const base = { session: 's', lastAtMs: at(0), messageIds: ['m1', 'm2'], tokens: ['alpha', 'beta', 'gamma', 'delta'] }
  // 同一话题、间隔不大 → 继续
  assert.equal(
    shouldBreak(base, { session: 's', lastAtMs: at(5), messageIds: [], tokens: ['alpha', 'beta'] }),
    false,
  )
  // 间隔超过 gapMinutes → 另起一段
  assert.equal(
    shouldBreak(base, { session: 's', lastAtMs: at(21), messageIds: [], tokens: ['alpha', 'beta'] }),
    true,
  )
  // 话题完全换了 → 另起一段
  assert.equal(
    shouldBreak(base, { session: 's', lastAtMs: at(1), messageIds: [], tokens: ['one', 'two', 'three', 'four'] }),
    true,
  )
  // 但助手的话只是对当前话题的回应，词不重叠也不切段
  assert.equal(
    shouldBreak(base, {
      session: 's',
      role: 'assistant',
      lastAtMs: at(1),
      messageIds: [],
      tokens: ['one', 'two', 'three', 'four'],
    }),
    false,
  )
  // 短消息不参与话题判断，避免「好」「嗯」把段落切碎
  assert.equal(shouldBreak(base, { session: 's', lastAtMs: at(1), messageIds: [], tokens: ['好'] }), false)
  // 段满强制断开
  assert.equal(
    shouldBreak(
      { ...base, messageIds: Array.from({ length: EPISODE.maxMessages }, (_, i) => `m${i}`) },
      { session: 's', lastAtMs: at(1), messageIds: [], tokens: ['alpha', 'beta'] },
    ),
    true,
  )
})

test('buildEpisode 取首条用户消息当标题，关键词来自整段', () => {
  const episode = buildEpisode({
    session: 's-1',
    startAtMs: t0,
    messages: [
      { id: 'm1', role: 'user', text: '记忆索引太长了，怎么砍', atMs: t0 },
      { id: 'm2', role: 'assistant', text: '把强度低的从记忆索引里淡出', atMs: at(1) },
      { id: 'm3', role: 'user', text: '那就按强度排序', atMs: at(2) },
    ],
    mood: { v: 0.62, e: 0.41, t: 0.5 },
  })
  assert.match(episode.id, /^epi-\d{14}-/)
  assert.equal(episode.turns, 2)
  assert.deepEqual(episode.messageIds, ['m1', 'm2', 'm3'])
  assert.equal(episode.startAt, '2026-12-01T10:00:00.000Z')
  assert.equal(episode.endAt, '2026-12-01T10:02:00.000Z')
  assert.match(episode.title, /^记忆索引/)
  assert.ok(episode.terms.includes('记忆'))
  assert.deepEqual(episode.mood, { v: 0.62, e: 0.41, t: 0.5 })
})

test('buildEpisode 没有用户消息时退回第一条', () => {
  const episode = buildEpisode({
    session: 's-1',
    startAtMs: t0,
    messages: [{ id: 'm1', role: 'assistant', text: '这条是助手的开场', atMs: t0 }],
  })
  assert.equal(episode.turns, 0)
  assert.match(episode.title, /开场/)
})

test('topTerms 按出现次数排，只留长词', () => {
  const terms = topTerms(['记忆 记忆 索引', '索引 情节 记忆'], 3)
  assert.equal(terms[0], '记忆')
  assert.ok(terms.includes('索引'))
  assert.equal(terms.length, 3)
})

test('episodeId 稳定，会话里的怪字符被清掉', () => {
  assert.equal(episodeId(t0, 'sess-1'), 'epi-20261201100000-sess1')
  assert.match(episodeId(t0, 'a/b:c'), /^epi-20261201100000-abc$/)
  assert.match(episodeId(t0, null), /default$/)
})

test('buffer：同话题连成一段，超时后交出上一段', () => {
  const buffer = createEpisodeBuffer({ ...EPISODE })
  const mood = { v: 0.6, e: 0.4, t: 0.5 }
  assert.equal(buffer.record('s1', { id: 'm1', role: 'user', text: 'alpha beta gamma delta', atMs: at(0) }, mood), null)
  assert.equal(buffer.record('s1', { id: 'm2', role: 'assistant', text: 'alpha beta gamma', atMs: at(1) }, mood), null)
  assert.ok(buffer.pending('s1'))

  const closed = buffer.record('s1', { id: 'm3', role: 'user', text: 'alpha beta gamma', atMs: at(30) }, mood)
  assert.ok(closed)
  assert.deepEqual(closed.messageIds, ['m1', 'm2'])
  assert.equal(closed.turns, 1)
  // 封段后新消息已经开好新的一段
  assert.deepEqual(buffer.pending('s1').messageIds, ['m3'])
})

test('buffer：一问一答话题不同也不算换段（回归：助手回复被切成碎段）', () => {
  const buffer = createEpisodeBuffer({ ...EPISODE })
  const mood = { v: 0.6, e: 0.4, t: 0.5 }
  buffer.record('s1', { id: 'm1', role: 'user', text: '已经重启了下一步做什么', atMs: at(0) }, mood)
  // 助手回复的词与提问几乎不重叠，但它仍属于当前这段
  assert.equal(buffer.record('s1', { id: 'm2', role: 'assistant', text: '记录链路是活的', atMs: at(1) }, mood), null)
  assert.deepEqual(buffer.pending('s1').messageIds, ['m1', 'm2'])
  // 隔了 43 分钟再开口，才把这两条封成一段
  const closed = buffer.record('s1', { id: 'm3', role: 'user', text: '现在再看看', atMs: at(44) }, mood)
  assert.ok(closed)
  assert.deepEqual(closed.messageIds, ['m1', 'm2'])
})

test('buffer：不足 minMessages 的碎段直接丢掉', () => {
  const buffer = createEpisodeBuffer({ ...EPISODE, minMessages: 2 })
  assert.equal(buffer.record('s1', { id: 'm1', role: 'user', text: 'alpha beta gamma delta', atMs: at(0) }), null)
  // 间隔超时，但上一段只有一条 → 不封
  assert.equal(buffer.record('s1', { id: 'm2', role: 'user', text: 'one two three four', atMs: at(30) }), null)
})

test('buffer：take 无条件收口，clear 清空', () => {
  const buffer = createEpisodeBuffer({ ...EPISODE })
  buffer.record('s1', { id: 'm1', role: 'user', text: 'alpha beta', atMs: at(0) })
  buffer.record('s1', { id: 'm2', role: 'user', text: 'alpha beta', atMs: at(1) })
  const taken = buffer.take('s1')
  assert.equal(taken.messageIds.length, 2)
  assert.equal(buffer.take('s1'), null)

  buffer.record('s2', { id: 'm3', role: 'user', text: 'alpha', atMs: at(2) })
  buffer.clear()
  assert.equal(buffer.pending('s2'), null)
})

test('buffer：flush 只在空闲超过 gap 时收口', () => {
  const buffer = createEpisodeBuffer({ ...EPISODE, gapMinutes: 20 })
  buffer.record('s1', { id: 'm1', role: 'user', text: 'alpha beta', atMs: at(0) })
  buffer.record('s1', { id: 'm2', role: 'user', text: 'alpha beta', atMs: at(1) })
  assert.equal(buffer.flush('s1', at(10)), null)
  const closed = buffer.flush('s1', at(25))
  assert.equal(closed.messageIds.length, 2)
  assert.deepEqual(buffer.flushAll(at(60)), [])
})

test('flashAll 一次收掉所有超时的会话', () => {
  const buffer = createEpisodeBuffer({ ...EPISODE, gapMinutes: 20 })
  buffer.record('a', { id: 'a1', role: 'user', text: 'alpha beta', atMs: at(0) })
  buffer.record('a', { id: 'a2', role: 'user', text: 'alpha beta', atMs: at(1) })
  buffer.record('b', { id: 'b1', role: 'user', text: 'one two', atMs: at(0) })
  buffer.record('b', { id: 'b2', role: 'user', text: 'one two', atMs: at(1) })
  const closed = buffer.flushAll(at(30))
  assert.equal(closed.length, 2)
  assert.deepEqual(closed.map((episode) => episode.session).sort(), ['a', 'b'])
})

test('replay：episode 事件写进 state.episodes，格式不对的跳过', () => {
  const episode = buildEpisode({
    session: 's-1',
    startAtMs: t0,
    messages: [
      { id: 'm1', role: 'user', text: '把索引砍短', atMs: t0 },
      { id: 'm2', role: 'assistant', text: '好的，按强度淡出', atMs: at(1) },
    ],
    mood: { v: 0.5, e: 0.5, t: 0.5 },
  })
  const { id: episodeKey, ...body } = episode
  const events = [
    { id: 'e1', at: new Date(at(2)).toISOString(), kind: 'episode', episodeId: episodeKey, ...body },
    { id: 'e2', at: new Date(at(3)).toISOString(), kind: 'episode' }, // 缺 id/startAt → 丢弃
  ]
  const { state, diagnostics } = fold(events)
  assert.equal(diagnostics.applied, 1)
  const saved = state.episodes[episode.id]
  assert.ok(saved)
  assert.equal(saved.turns, 1)
  assert.deepEqual(saved.messageIds, ['m1', 'm2'])
  assert.deepEqual(saved.mood, { v: 0.5, e: 0.5, t: 0.5 })
})

test('episodeLine 给人看的一行摘要', () => {
  const line = episodeLine({
    startAt: new Date(t0).toISOString(),
    title: '把索引砍短',
    mood: { v: 0.6, e: 0.4, t: 0.5 },
  })
  assert.match(line, /把索引砍短/)
  assert.match(line, /心情 60\/40/)
})

function episodeFixture(id, startAt, title, terms, turns = 1) {
  return {
    id,
    session: 's',
    startAt: new Date(startAt).toISOString(),
    endAt: new Date(startAt + 60_000).toISOString(),
    messageIds: [`${id}-1`, `${id}-2`],
    turns,
    title,
    gist: terms.join(' '),
    terms,
    mood: { v: 0.6, e: 0.4, t: 0.5 },
  }
}

test('findEpisodes：按关键词重叠命中旧情节，太旧的不算', () => {
  const state = {
    episodes: {
      a: episodeFixture('a', at(0), '情节层怎么切段', ['情节', '切段', '话题']),
      b: episodeFixture('b', at(-60 * 24 * 200), '很久以前的闲聊', ['闲聊', '天气']),
    },
  }
  const hits = findEpisodes(state, '情节层的切段逻辑还要改', { nowMs: at(30) })
  assert.deepEqual(hits.map((item) => item.id), ['a'])
  assert.deepEqual(findEpisodes(state, '', { nowMs: at(30) }), [])
  assert.deepEqual(findEpisodes(state, '完全无关的一句话呀', { nowMs: at(30) }), [])
})

test('openLoops：问句没接上就提醒，接上了就不提', () => {
  const open = episodeFixture('open', at(-120), '下一步做什么？', ['下一步', '做什么'], 2)
  const follow = episodeFixture('follow', at(-60), '接着做下一步', ['下一步', '接着'], 1)
  const state = { episodes: { open, follow } }
  // 后面有一段同样聊「下一步」的 → 已经接上，不提
  assert.deepEqual(openLoops(state, { nowMs: at(0) }), [])
  assert.deepEqual(openLoops({ episodes: { open } }, { nowMs: at(0) }).map((item) => item.id), ['open'])
  // 刚说完的不提，留点时间让它真的没下文
  assert.deepEqual(openLoops({ episodes: { open } }, { nowMs: at(-115) }), [])
})

test('elapsedLabel / episodeRecallLine / loopLine 给出短文案', () => {
  assert.equal(elapsedLabel(at(0), at(0)), '刚刚')
  assert.equal(elapsedLabel(at(0), at(3)), '3 分钟前')
  assert.equal(elapsedLabel(at(0), at(120)), '2 小时前')
  assert.equal(elapsedLabel(at(0), at(60 * 24 * 3)), '3 天前')
  const episode = episodeFixture('a', at(-60 * 24 * 2), '情节层怎么切段', ['情节'], 3)
  assert.equal(episodeRecallLine(episode, at(0)), '「情节层怎么切段」（2 天前，当时聊了 3 轮）')
  assert.equal(loopLine(episode, at(0)), '上次有件事没接上：「情节层怎么切段」（2 天前）')
  assert.equal(episodeRecallLine(null), '')
  assert.equal(loopLine(null), '')
})
