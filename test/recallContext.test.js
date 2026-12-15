import test from 'node:test'
import assert from 'node:assert/strict'
import { beginQuery, createRecallContexts } from '../src/recallContext.js'
import { buildIndex, recallLines } from '../src/indexer.js'
import { memoryIndex } from '../src/memory.js'

test('同文请求逆序返回时旧向量不覆盖新向量', async () => {
  const entry = createRecallContexts()({ id: 'a' })
  const pending = []
  const embedder = { embed: () => new Promise(resolve => pending.push(resolve)) }
  for (const id of ['old', 'new']) beginQuery(entry, '继续', id, embedder, assert.fail)
  pending[1]([[2]])
  pending[0]([[1]])
  await Promise.resolve()
  assert.deepEqual(entry.query.vector, [2])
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
