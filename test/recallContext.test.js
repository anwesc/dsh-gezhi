import test from 'node:test'
import assert from 'node:assert/strict'
import { beginQuery, createRecallContexts, createRecallFilter, cueKind } from '../src/recallContext.js'
import { episodeRecallLine } from '../src/episode.js'
import { buildIndex, recallLines } from '../src/indexer.js'
import { memoryIndex } from '../src/memory.js'

test('同文请求逆序返回时旧向量不覆盖新向量', async () => {
  const entry = createRecallContexts()({ id: 'a' })
  const pending = []
  const embedder = { embed: () => new Promise(resolve => pending.push(resolve)) }
  for (const id of ['old', 'new']) beginQuery(entry, '索引重建', id, embedder, assert.fail)
  pending[1]([[2]])
  pending[0]([[1]])
  await Promise.resolve()
  assert.deepEqual(entry.query.vector, [2])
})

test('确认语不检索，继续仅继承本会话最近主题且复用向量', async () => {
  const get = createRecallContexts()
  const a = get({ id: 'a' })
  let calls = 0
  const embedder = { async embed() { calls++; return [[1]] } }
  const send = text => beginQuery(a, text, text, embedder, assert.fail)
  const topic = send('继续优化索引')
  for (const text of ['好的。', '可以', 'OK！']) assert.equal(send(text).text, '')
  assert.equal(send('可以，继续下一步！'), topic)
  await Promise.resolve()
  assert.deepEqual(send('继续').vector, [1])
  assert.equal(calls, 1)
  assert.equal(beginQuery(get({ id: 'b' }), '继续').text, '')
  const next = send('USB')
  assert.equal(send('下一步'), next)
  assert.equal(next.text, 'USB')
})

test('整句追问才继承，有具体目标、否定或版本号时独立检索', () => {
  for (const text of ['那接下来 怎么做？', '下一步呢？', '当前插件继续下一步', '那该怎么验证?', '好的，继续吧']) {
    assert.equal(cueKind(text), 'continue', text)
  }
  for (const text of ['接下来怎么做蓝牙测试？', '当前插件继续下一步，检查索引', '怎么验证 USB？', '不要继续', '继续 0.3.5']) {
    assert.equal(cueKind(text), 'topic', text)
  }
})

test('步骤追问复用向量但意图仅保留一轮，不能跨目录或会话继承', async () => {
  const get = createRecallContexts()
  const a = get({ id: 'a' })
  const calls = []
  const embedder = { async embed([text]) { calls.push(text); return [[1]] } }
  const send = (entry, text, cwd = 'p') => beginQuery(entry, text, text, embedder, assert.fail, cwd)
  const query = send(a, '索引重建原理')
  await Promise.resolve()
  assert.equal(send(a, '怎么验证？'), query)
  assert.equal(a.wantsSteps, true)
  assert.deepEqual(query.vector, [1])
  assert.equal(send(a, '下一步呢？'), query)
  assert.equal(a.wantsSteps, false)
  assert.equal(send(get({ id: 'b' }), '怎么验证？').text, '')
  assert.equal(send(a, '那接下来怎么做？', 'new').text, '')
  assert.deepEqual(calls, ['索引重建原理'])
})

test('混合召回去掉确认语和近重复片段，补齐不同版本的候选', () => {
  const text = '插件对话索引的增量重建已经通过全部回归测试 v1'
  const docs = ['继续', text, text + '！', text + '啦', text.replace('v1', 'v2')].map((text, i) => ({ text, id: String(i) }))
  const index = buildIndex(docs)
  assert.equal(recallLines(index, '可以，继续', {}, { vectorHits: docs }), '')
  const result = recallLines(index, '插件对话索引', {}, { vectorHits: docs })
  assert.match(result, /v1/)
  assert.match(result, /v2/)
  assert.doesNotMatch(result, /继续/)
})

test('向量和字面召回都排除当前 ID', () => {
  const text = '插件审查优化方案'
  const index = buildIndex([{ id: 'now', text }])
  assert.equal(recallLines(index, text, {}, { excludeId: 'now', vectorHits: [{ id: 'now' }] }), '')
})

test('长标题只按展示内容去重，前缀相同但结论不同的历史仍可召回', () => {
  const entry = createRecallContexts()({ id: 'a' })
  const prefix = '索引重建的兼容性测试与发布策略'.repeat(3)
  const v1 = `${prefix}：采用 v1`
  const v2 = `${prefix}：采用 v2`
  const episode = { title: v1, startAt: new Date(0).toISOString() }
  assert.match(episodeRecallLine(episode, 60000), /…」/)
  beginQuery(entry, '索引重建')
  const first = createRecallFilter(entry)
  assert.ok(first.acceptHistory(v1))
  assert.equal(first.acceptEpisode(episode), false)
  assert.equal(first.counts.crossChannel, 1)
  first.finish(true, false)
  beginQuery(entry, '继续')
  const next = createRecallFilter(entry)
  assert.equal(next.acceptHistory(v1), false)
  assert.ok(next.acceptHistory(v2))
  assert.equal(next.acceptEpisode({ ...episode, title: v2 }), false)
  assert.equal(next.counts.crossTurn, 2)
})

test('仅展示标题不会屏蔽完整历史；去重不跨会话或工作目录', () => {
  const get = createRecallContexts()
  const a = get({ id: 'a' })
  const b = get({ id: 'b' })
  const send = (entry, text, project = 'p') => beginQuery(entry, text, null, null, null, project)
  const title = '索引重建需要先读取日志并且保留旧索引'.repeat(3)
  send(a, '索引重建')
  const first = createRecallFilter(a)
  assert.ok(first.acceptEpisode({ title }))
  assert.equal(first.acceptEpisode({ title, turns: 2 }), false)
  assert.equal(first.counts.episodeDuplicates, 1)
  first.finish(false, true)
  send(a, '好的')
  send(a, '继续')
  const next = createRecallFilter(a)
  assert.equal(next.acceptEpisode({ title }), false)
  assert.ok(next.acceptHistory(title))
  send(b, '索引重建')
  send(b, '继续')
  assert.ok(createRecallFilter(b).acceptEpisode({ title }))
  send(a, '继续', 'other')
  assert.equal(a.query.text, '')
  assert.ok(createRecallFilter(a).acceptEpisode({ title }))
})

test('旧项目页按完整目录段归属：只带当前目录对应项目 + 全局，别的项目不因置顶或 cue 被带进来', () => {
  const paths = ['projects/sdk/page', 'projects/sdk2/page', 'projects/other/pin', 'global/style', 'notes/plain']
  const now = Date.now()
  const pages = paths.map(path => ({ path, title: path, pinned: path.endsWith('/pin'), updatedAt: new Date(now).toISOString() }))
  const selected = (cwd, cue = '') => memoryIndex({ pages }, now, cue, { cwd, strongThreshold: 0 }).selected.map(x => x.path).sort()
  assert.deepEqual(selected('D:\\work\\SDK2\\src'), ['global/style', 'notes/plain', 'projects/sdk2/page'])
  assert.deepEqual(selected('/work/sdk2', '看看 SDK 的进度'), ['global/style', 'notes/plain', 'projects/sdk2/page'])
  // 没有目录上下文：只有全局块，旧项目页不进来
  assert.deepEqual(selected(undefined), ['global/style', 'notes/plain'])
})

test('显式 scope 决定注入：全局每条都带，工作区只带命中的 id；两种 id 不相通', () => {
  const now = Date.now()
  const at = new Date(now).toISOString()
  const pages = Object.fromEntries([
    { path: 'notes/global', title: 'g', scope: 'global', updatedAt: at },
    { path: 'notes/a', title: 'a', scope: 'workspace', workspace: 'aaaaaaaaaaaaaaaaaaaaaaaa', updatedAt: at },
    { path: 'notes/b', title: 'b', scope: 'workspace', workspace: 'bbbbbbbbbbbbbbbbbbbbbbbb', updatedAt: at },
  ].map(p => [p.path, p]))
  const selected = (options) => memoryIndex({ pages }, now, '', { strongThreshold: 0, ...options }).selected.map(x => x.path).sort()
  assert.deepEqual(selected({ workspace: 'aaaaaaaaaaaaaaaaaaaaaaaa' }), ['notes/a', 'notes/global'])
  assert.deepEqual(selected({ workspace: 'bbbbbbbbbbbbbbbbbbbbbbbb' }), ['notes/b', 'notes/global'])
  assert.deepEqual(selected({}), ['notes/global'])
  // 按旧目录名（legacy:<段>）也能命中同一批页
  assert.deepEqual(selected({ cwd: 'D:\\work\\SDK2\\src' }), ['notes/global'])
  assert.deepEqual(selected({ scope: 'all' }), ['notes/a', 'notes/b', 'notes/global'])
})

test('摘要页按来源归范围：全出自同一个旧项目才算那个项目，混来源或认不出来当全局', () => {
  const now = new Date().toISOString()
  const page = (path, extra = {}) => ({ path, title: path, updatedAt: now, ...extra })
  const pages = Object.fromEntries([
    page('projects/mist-sdk/a', { supersededBy: 'digest/mist-sdk-1' }),
    page('projects/other/b', { supersededBy: 'digest/mix' }),
    page('digest/mist-sdk-1', { kind: 'fold', sources: ['projects/mist-sdk/a'] }),
    page('digest/mix', { kind: 'fold', sources: ['projects/mist-sdk/a', 'projects/other/b'] }),
    page('digest/notes-mist', { kind: 'fold', sources: ['notes/x', 'projects/mist-sdk/a'] }),
    page('digest/notes-only', { kind: 'fold', sources: ['notes/y'] }),
    page('projects/mist-sdk/top', { salience: 1 }),
  ].map(p => [p.path, p]))
  const got = memoryIndex({ pages }, Date.now(), '', { cwd: 'D:\\code\\dsh-personality', strongThreshold: 0 })
    .selected.map(x => x.path)
  assert.deepEqual(got.sort(), ['digest/mix', 'digest/notes-mist', 'digest/notes-only'])
  // 当前目录正是 mist-sdk 时，按来源归属的摘要页跟着进来
  const inMist = memoryIndex({ pages }, Date.now(), '', { cwd: 'D:\\code\\mist-sdk', strongThreshold: 0 })
    .selected.map(x => x.path).sort()
  assert.deepEqual(inMist, ['digest/mist-sdk-1', 'digest/mix', 'digest/notes-mist', 'digest/notes-only', 'projects/mist-sdk/top'])
})
