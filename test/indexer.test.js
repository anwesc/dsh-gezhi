import test from 'node:test'
import assert from 'node:assert/strict'

import { INDEXER, buildIndex, fuseHits, recallLines, recallLinesDetailed, scopeIndex, searchIndex, snippet, tokenize } from '../src/indexer.js'

const docs = [
  { id: 'a', role: 'user', text: '以后周末别排活，我想休息', at: '2026-11-01T10:00:00.000Z' },
  { id: 'b', role: 'assistant', text: '记忆图谱的三栏布局已经改好了，设置页左边是目录', at: '2026-11-02T10:00:00.000Z' },
  { id: 'c', role: 'user', text: '今天天气不错，出去走走', at: '2026-11-03T10:00:00.000Z' },
]

test('indexer: 中文按二元组切，英文按词切，停用单字丢掉', () => {
  const tokens = tokenize('记忆图谱 Memory Graph v2 的 了')
  assert.ok(tokens.includes('记忆'))
  assert.ok(tokens.includes('图谱'))
  assert.ok(tokens.includes('memory'))
  assert.ok(tokens.includes('graph'))
  assert.ok(tokens.includes('v2'))
  assert.ok(!tokens.includes('的'))
  assert.deepEqual(tokenize(''), [])
})

test('indexer: 命中排在前面，且只返回过线的结果', () => {
  const index = buildIndex(docs)
  const hits = searchIndex(index, '记忆图谱三栏布局', { limit: 2 })
  assert.equal(hits[0].id, 'b')
  assert.ok(hits[0].score > 0)
  assert.deepEqual(searchIndex(index, '完全无关的词'), [])
})

test('indexer: 空索引和空查询不炸', () => {
  assert.deepEqual(searchIndex(buildIndex([]), '记忆'), [])
  assert.deepEqual(searchIndex(buildIndex(docs), ''), [])
  assert.equal(recallLines(buildIndex([]), '记忆'), '')
})

test('indexer: 召回带角色前缀，可整体关掉，条数受 maxLines 限制', () => {
  const index = buildIndex(docs)
  const text = recallLines(index, '记忆图谱三栏布局', { recallMaxLines: 2 })
  assert.match(text, /【相关】/)
  assert.match(text, /- (你|我)：/)
  assert.match(text, /三栏布局/)
  assert.equal(recallLines(index, '记忆图谱三栏布局', { recallEnabled: false }), '')
  assert.equal(recallLines(index, '记忆图谱三栏布局', { recallMaxLines: 0 }), '')
  const one = recallLines(index, '记忆图谱三栏布局', { recallMaxLines: 1 })
  assert.equal(one.split('\n').length, 2)
})

test('indexer: 片段从命中处截，避免整条消息进注入', () => {
  const long = `${'开场白'.repeat(20)}记忆图谱三栏布局${'结尾'.repeat(20)}`
  const cut = snippet(long, '三栏布局', 40)
  assert.ok(cut.length <= 42, `length=${cut.length}`)
  assert.ok(cut.includes('三栏布局'))
  assert.ok(cut.startsWith('…') || cut.endsWith('…'))
  assert.ok(INDEXER.minScore > 0 && INDEXER.maxDocs > 0)
})

test('indexer: 向量命中能和字面结果融合，轮到同义词场景', () => {
  const index = buildIndex(docs)
  // 「啰嗦」字面对不上「太长」；这里用向量命中模拟语义召回
  const vectorHits = [{ id: 'a', at: '2026-11-01T10:00:00.000Z', score: 0.82 }]
  const text = recallLines(index, '回复太啰嗦了', { recallMaxLines: 2 }, { vectorHits })
  assert.match(text, /【相关】/)
  assert.match(text, /周末别排活/)

  const fused = fuseHits(index, [], vectorHits, 2)
  assert.equal(fused[0].id, 'a')
  assert.ok(fused[0].score > 0)
  // 不存在的文档 id 不参与融合
  assert.deepEqual(fuseHits(index, [], [{ id: 'zzz', score: 1 }], 2), [])
})

test('继续沿用原问题：排除刚给的回答，问验证步骤时才保留操作说明', () => {
  const cue = '分析一下当前人格插件的记忆召回机制'
  const index = buildIndex([
    { session: 'b', role: 'assistant', text: `重启后，在同一个会话依次发送三条消息：1. ${cue} 2. 继续 3. 调用 persona_recall_debug` },
    { session: 'a', role: 'user', text: cue },
    { session: 'a', role: 'assistant', text: '当前人格插件的记忆召回包括长期记忆索引和历史对话检索。' },
    { session: 'a', role: 'user', text: '继续' },
  ].map((doc, i) => ({ ...doc, id: String(i), project: 'p' })))
  const scoped = scopeIndex(index, 'p', 'a', '1')
  const result = recallLinesDetailed(scoped, cue, {}, { vectorHits: [{ id: '2', score: 1 }] })
  assert.equal(result.recentExcluded, 1)
  assert.equal(result.lowValue, 1)
  assert.equal(result.text, '')
  assert.match(recallLines(scoped, '如何验证人格插件的记忆召回机制'), /依次发送/)
})

test('近邻窗口只排除本会话最近两个实质问题之后的助手消息', () => {
  const messages = ['第一次提问', '早期结论', '第二次提问', '近期回答', '第三次提问', '其他会话回答', '好的', '继续', '本轮进度']
  const index = buildIndex(messages.map((text, i) => ({
    text, session: i === 5 ? 'b' : 'a', project: 'p', role: [1, 3, 5, 8].includes(i) ? 'assistant' : 'user',
  })))
  const scoped = scopeIndex(index, 'p', 'a', '4')
  assert.deepEqual(scoped.docs.map(doc => doc.text), ['第一次提问', '早期结论', '第二次提问', '其他会话回答'])
  assert.equal(scoped.recentExcluded, 2)
  assert.equal(index.docs.length, messages.length)
})

test('相近字面分数时优先技术决策，纯进度不补位', () => {
  const index = buildIndex(['索引重建相关资料', '索引重建采用增量', '我先检查索引重建'].map(text => ({ role: 'assistant', text })))
  const result = recallLinesDetailed(index, '索引重建', { recallMaxLines: 1 })
  assert.match(result.text, /采用增量/)
  assert.equal(result.lowValue, 1)
  assert.equal(recallLines(buildIndex([{ role: 'assistant', text: '我先检查索引重建' }]), '索引重建'), '')
})

test('长问题仅重合一个泛词不注入，弱向量不抬分，短技术词仍可命中', () => {
  const index = buildIndex([{ id: 'a', text: '当前温度正常' }, { id: 'b', text: 'USB 枚举失败' }])
  const result = recallLinesDetailed(index, '当前人格插件的记忆机制', {}, { vectorHits: [{ id: 'b', score: 0.1 }] })
  assert.equal(result.text, '')
  assert.equal(result.weakVectors, 1)
  assert.equal(result.lowValue, 1)
  assert.match(recallLines(index, 'USB'), /枚举失败/)
  assert.match(recallLines(index, '如何处理 USB 设备异常'), /枚举失败/)
})
