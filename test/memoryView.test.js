/**
 * 记忆索引视图：把「全局 + 每个工作区」各自算一遍，给设置页摊开看。
 * 它只是 memoryIndex 的只读汇总，不写事件、不调模型。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildMemoryView, defaultWorkspaceLabel } from '../src/memoryView.js'

const AT = Date.parse('2026-12-01T10:00:00+08:00')
const WS_A = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const WS_B = 'bbbbbbbbbbbbbbbbbbbbbbbb'

function page(path, extra = {}) {
  return { path, title: path, gist: `${path} 的要点`, content: `${path} 的正文`, updatedAt: new Date(AT).toISOString(), tags: ['测试'], ...extra }
}

test('memoryView: 全局排第一，工作区各自一套预算，标签可覆盖', () => {
  const state = {
    pages: Object.fromEntries([
      page('notes/global-a', { scope: 'global', gist: '全局要点一' }),
      page('notes/ws-a', { scope: 'workspace', workspace: WS_A, gist: '项目要点一' }),
      page('notes/ws-b', { scope: 'workspace', workspace: WS_B, content: '别处要点' }),
      page('worklog/2026-11-30/dsh-personality', { content: '旧目录里的项目要点' }),
    ].map((item) => [item.path, item])),
  }
  const view = buildMemoryView(state, AT, {
    memory: { globalMaxChars: 400, indexMaxChars: 400 },
    labels: { [WS_A]: 'sdk 项目' },
  })
  assert.equal(view.scopes[0].key, 'global')
  assert.deepEqual(
    view.scopes.slice(1).map((item) => item.key).sort(),
    [`workspace:${WS_A}`, `workspace:${WS_B}`, 'workspace:legacy:dsh-personality'].sort(),
  )
  const byKey = Object.fromEntries(view.scopes.map((item) => [item.key, item]))
  assert.equal(byKey.global.label, '全局')
  assert.equal(byKey[`workspace:${WS_A}`].label, 'sdk 项目')
  assert.equal(byKey[`workspace:${WS_B}`].label, 'bbbbbbbb…')
  assert.equal(byKey['workspace:legacy:dsh-personality'].label, 'dsh-personality')
  assert.equal(byKey['workspace:legacy:dsh-personality'].legacy, true)
  assert.equal(byKey[`workspace:${WS_A}`].legacy, false)

  // 每个范围只装自己的页，预算也是各自那一份
  const global = view.scopes[0]
  assert.equal(global.entries.length, 1)
  assert.equal(global.entries[0].path, 'notes/global-a')
  assert.equal(global.entries[0].via, 'strong')
  assert.deepEqual(global.budget, { chars: 400 })
  assert.match(global.entries[0].text, /全局要点一/)

  const sdk = byKey[`workspace:${WS_A}`]
  assert.deepEqual(sdk.budget, { chars: 400 })
  assert.equal(global.usedChars, global.entries.reduce((sum, entry) => sum + entry.text.length, 0))
  assert.equal(global.choices.length, 1)
  assert.equal(global.choices[0].selected, true)
  assert.match(sdk.entries[0].text, /项目要点一/)
  assert.ok(!sdk.entries.some((entry) => entry.path.includes('ws-b')))

  assert.deepEqual(view.total, { scopes: 4, pages: 4, lines: 4, candidates: 4, omitted: 0 })
})

test('memoryView: 预算不够时如实报候选/排队数，隐藏页不占范围', () => {
  const state = {
    pages: Object.fromEntries([
      page('notes/global-a', { scope: 'global' }),
      page('notes/global-b', { scope: 'global' }),
      page('notes/global-c', { scope: 'global' }),
      page('notes/forgotten', { scope: 'global', forgottenAt: new Date(AT).toISOString() }),
    ].map((item) => [item.path, item])),
  }
  // 每条摘要行约 53 字；100 字只装得下一条
  const view = buildMemoryView(state, AT, { memory: { globalMaxChars: 100 } })
  const global = view.scopes[0]
  assert.equal(global.pages, 3)
  assert.equal(global.entries.length, 1)
  assert.equal(global.candidates, 3)
  assert.equal(global.omitted, 2)
  assert.equal(view.total.omitted, 2)
})

test('memoryView: 没有记忆时也保留一个空的全局范围', () => {
  const view = buildMemoryView({ pages: {} }, AT)
  assert.equal(view.scopes.length, 1)
  assert.equal(view.scopes[0].key, 'global')
  assert.deepEqual(view.scopes[0].entries, [])
  assert.deepEqual(view.total, { scopes: 1, pages: 0, lines: 0, candidates: 0, omitted: 0 })
})

test('memoryView: 新工作区 id 的兜底标签取前 8 位，旧目录名原样显示', () => {
  assert.equal(defaultWorkspaceLabel(WS_A), 'aaaaaaaa…')
  assert.equal(defaultWorkspaceLabel('legacy:sdk'), 'sdk')
  assert.equal(defaultWorkspaceLabel('legacy:'), 'legacy:')
  assert.equal(defaultWorkspaceLabel(''), '工作区')
})
