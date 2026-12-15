import test from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, createMessageIndex, scopeIndex } from '../src/indexer.js'
import { searchVectors } from '../src/vectors.js'

test('增量索引跳过非消息，窗口淘汰后与重建一致，替换日志后重新读取', () => {
  const options = { maxDocs: 2 }
  const get = createMessageIndex(options)
  const events = [{ kind: 'message', text: '旧词旧词' }]
  const first = get(events).docs[0]
  events.push({ kind: 'affect', text: '不计入' }, { kind: 'message', text: '新词' })
  assert.equal(get(events).docs[0], first)
  events.push({ kind: 'message', text: '   ' }, { kind: 'message', text: '最新词' })
  assert.deepEqual(get(events), buildIndex(events, options))
  assert.equal(get(events).df.has('旧词'), false)
  const replaced = events.slice().reverse()
  assert.deepEqual(get(replaced), buildIndex(replaced, options))
})

test('旧消息仅原会话可见，向量限制数量前过滤项目和当前消息', () => {
  const index = buildIndex(['a', 'b', 'c', 'd', 'e'].map((id, i) => ({
    id, text: '关键词', session: i === 0 ? 's' : 'other', project: [null, null, 'X', 'Y', 'X'][i],
  })))
  const ids = new Set(scopeIndex(index, 'X', 's', 'e').docs.map(doc => doc.id))
  assert.deepEqual([...ids], ['a', 'c'])
  assert.equal(scopeIndex(index).docs.length, 0)
  const items = [{ id: 'd', vec: [1, 0] }, { id: 'c', vec: [1, 1] }]
  assert.equal(searchVectors({ items }, [1, 0], 1, ids)[0].id, 'c')
})
