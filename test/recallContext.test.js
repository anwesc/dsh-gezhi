import test from 'node:test'
import assert from 'node:assert/strict'
import { beginQuery, createRecallContexts } from '../src/recallContext.js'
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

test('项目按完整目录段匹配，保留置顶、全局和主动点名的项目', () => {
  const paths = ['projects/sdk/page', 'projects/sdk2/page', 'projects/other/pin', 'global/style']
  const now = Date.now()
  const pages = paths.map(path => ({ path, title: path, pinned: path.endsWith('/pin'), updatedAt: new Date(now).toISOString() }))
  const selected = (cwd, cue = '') => memoryIndex({ pages }, now, cue, { cwd, strongThreshold: 0 }).selected.map(x => x.path).sort()
  assert.deepEqual(selected('D:\\work\\SDK2\\src'), paths.slice(1).sort())
  assert.deepEqual(selected('/work/sdk2', '看看 SDK 的进度'), [...paths].sort())
  assert.deepEqual(selected(undefined), [...paths].sort())
})
