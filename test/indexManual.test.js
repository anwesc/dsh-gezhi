/**
 * 记忆索引的「自选」与「按工作区删除」：都走事件（index-set / forget-scope），
 * 重放能恢复，且只影响目标范围。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { makeEvent } from '../src/journal.js'
import { applyEvent, fold } from '../src/replay.js'
import { memoryIndex } from '../src/memory.js'
import { buildMemoryView } from '../src/memoryView.js'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-20T10:00:00+08:00')
const WS_A = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const WS_B = 'bbbbbbbbbbbbbbbbbbbbbbbb'

const page = (path, extra = {}) => ({
  path,
  title: `页 ${path}`,
  gist: `要点 ${path}`,
  content: `正文 ${path} 的内容`,
  updatedAt: new Date(NOW - DAY_MS).toISOString(),
  salience: 1,
  ...extra,
})

const ev = (kind, payload, ms = NOW) => makeEvent(kind, 'dev', payload, new Date(ms))
const stateOf = (events) => fold(events).state

const base = [
  ev('page', page('notes/g1', { scope: 'global' })),
  ev('page', page('notes/g2', { scope: 'global' })),
  ev('page', page('notes/g3', { scope: 'global' })),
  ev('page', page('notes/a1', { scope: 'workspace', workspace: WS_A })),
  ev('page', page('notes/a2', { scope: 'workspace', workspace: WS_A })),
  ev('page', page('notes/b1', { scope: 'workspace', workspace: WS_B })),
]

test('index-set: 全局自选按勾选顺序替换自动挑选，恢复自动后回到原样', () => {
  const auto = memoryIndex(stateOf(base), NOW, '', { scope: 'global' })
  assert.deepEqual(auto.blocks.global.selected.map((entry) => entry.path), ['notes/g1', 'notes/g2', 'notes/g3'])

  const manual = stateOf([
    ...base,
    ev('index-set', { scope: 'global', paths: ['notes/g3', 'notes/g1'] }, NOW + 1),
  ])
  const picked = memoryIndex(manual, NOW, '', { scope: 'global' })
  assert.deepEqual(picked.blocks.global.selected.map((entry) => entry.path), ['notes/g3', 'notes/g1'])
  assert.ok(picked.blocks.global.selected.every((entry) => entry.via === 'manual'))
  assert.ok(!picked.text.includes('notes/g2'))

  const restored = stateOf([
    ...base,
    ev('index-set', { scope: 'global', paths: ['notes/g3', 'notes/g1'] }, NOW + 1),
    ev('index-set', { scope: 'global', paths: [] }, NOW + 2),
  ])
  assert.deepEqual(restored.indexOverrides, {})
  const back = memoryIndex(restored, NOW, '', { scope: 'global' })
  assert.deepEqual(back.blocks.global.selected.map((entry) => entry.path), ['notes/g1', 'notes/g2', 'notes/g3'])
  assert.ok(back.blocks.global.selected.every((entry) => entry.via === 'fixed'))
})

test('index-set: 工作区自选也按勾选顺序；不影响全局与别的工作区', () => {
  const state = stateOf([
    ...base,
    ev('index-set', { scope: 'workspace', workspace: WS_A, paths: ['notes/a2', 'notes/a1'] }, NOW + 1),
  ])
  const a = memoryIndex(state, NOW, '', { scope: 'workspace', workspace: WS_A })
  assert.deepEqual(a.blocks.workspace.selected.map((entry) => entry.path), ['notes/a2', 'notes/a1'])
  assert.ok(a.blocks.workspace.selected.every((entry) => entry.via === 'manual'))

  const other = memoryIndex(state, NOW, '', { scope: 'workspace', workspace: WS_B })
  assert.deepEqual(other.blocks.workspace.selected.map((entry) => entry.path), ['notes/b1'])
  assert.equal(other.blocks.workspace.selected[0].via, 'fixed')

  const global = memoryIndex(state, NOW, '', { scope: 'global' })
  assert.equal(global.blocks.global.selected.length, 3)
  assert.ok(global.blocks.global.selected.every((entry) => entry.via === 'fixed'))

  const view = buildMemoryView(state, NOW)
  const globalItem = view.scopes.find((item) => item.scope === 'global')
  const aItem = view.scopes.find((item) => item.scope === 'workspace' && item.workspace === WS_A)
  assert.equal(globalItem.manual, false)
  assert.equal(aItem.manual, true)
  assert.deepEqual(aItem.entries.map((entry) => entry.path), ['notes/a2', 'notes/a1'])
  assert.deepEqual(aItem.pickedPaths, ['notes/a2', 'notes/a1'])
  assert.equal(aItem.choices.length, 2)
  assert.ok(aItem.choices.every((choice) => choice.selected))
})

test('index-set: manual:true 的空数组保存成清空索引，不会自动补回；不带 manual 才恢复自动', () => {
  const emptied = stateOf([
    ...base,
    ev('index-set', { scope: 'global', paths: [], manual: true }, NOW + 1),
  ])
  assert.deepEqual(emptied.indexOverrides.global.paths, [])
  const index = memoryIndex(emptied, NOW, '', { scope: 'global' })
  assert.equal(index.blocks.global.text, '')
  assert.equal(index.blocks.global.selected.length, 0)
  const globalItem = buildMemoryView(emptied, NOW).scopes.find((item) => item.scope === 'global')
  assert.equal(globalItem.manual, true)
  assert.equal(globalItem.entries.length, 0)
  assert.deepEqual(globalItem.pickedPaths, [])
  assert.ok(globalItem.choices.every((choice) => choice.selected === false))
  assert.ok(globalItem.pages > 0, '清空索引不会删除记忆页')

  const restored = stateOf([
    ...base,
    ev('index-set', { scope: 'global', paths: [], manual: true }, NOW + 1),
    ev('index-set', { scope: 'global', paths: [] }, NOW + 2),
  ])
  assert.deepEqual(restored.indexOverrides, {})
  assert.equal(buildMemoryView(restored, NOW).scopes.find((item) => item.scope === 'global').manual, false)
})

test('index-set / forget-scope: 非法事件被跳过，reset all 清掉自选', () => {
  const state = stateOf(base)
  assert.equal(applyEvent(state, ev('index-set', { scope: 'nope', paths: ['notes/g1'] }, NOW + 1)), false)
  assert.equal(applyEvent(state, ev('index-set', { scope: 'global', paths: [''] }, NOW + 2)), false)
  assert.equal(applyEvent(state, ev('index-set', { scope: 'global', paths: 'notes/g1' }, NOW + 3)), false)
  assert.equal(applyEvent(state, ev('forget-scope', { scope: 'workspace', workspace: '不是 id' }, NOW + 4)), false)

  const afterReset = stateOf([
    ...base,
    ev('index-set', { scope: 'global', paths: ['notes/g1'] }, NOW + 1),
    ev('reset', { scope: 'all' }, NOW + 2),
  ])
  assert.deepEqual(afterReset.indexOverrides, {})
})

test('forget-scope: 只软删目标工作区的页并清掉该范围自选，之后新页照常出现', () => {
  const state = stateOf([
    ...base,
    ev('index-set', { scope: 'global', paths: ['notes/g1'] }, NOW + 1),
    ev('index-set', { scope: 'workspace', workspace: WS_A, paths: ['notes/a2'] }, NOW + 2),
    ev('forget-scope', { scope: 'workspace', workspace: WS_A, why: '测试删除' }, NOW + 3),
  ])
  assert.ok(state.pages['notes/a1'].forgottenAt)
  assert.ok(state.pages['notes/a2'].forgottenAt)
  assert.equal(state.pages['notes/a2'].forgottenWhy, '测试删除')
  assert.ok(!state.pages['notes/g1'].forgottenAt)
  assert.ok(!state.pages['notes/b1'].forgottenAt)
  assert.equal(state.indexOverrides[`workspace:${WS_A}`], undefined)
  assert.deepEqual(state.indexOverrides.global.paths, ['notes/g1'])
  assert.deepEqual(
    memoryIndex(state, NOW, '', { scope: 'workspace', workspace: WS_A }).blocks.workspace.selected,
    [],
  )
  assert.equal(state.pages['notes/a1'].forgottenAt, state.pages['notes/a2'].forgottenAt)

  const viewA = buildMemoryView(state, NOW).scopes.find((item) => item.scope === 'workspace' && item.workspace === WS_A)
  assert.equal(viewA, undefined)

  const later = stateOf([
    ...base,
    ev('index-set', { scope: 'workspace', workspace: WS_A, paths: ['notes/a2'] }, NOW + 2),
    ev('forget-scope', { scope: 'workspace', workspace: WS_A }, NOW + 3),
    ev('page', page('notes/a3', { scope: 'workspace', workspace: WS_A }), NOW + 4),
  ])
  const viewAfter = buildMemoryView(later, NOW).scopes.find((item) => item.scope === 'workspace' && item.workspace === WS_A)
  assert.equal(viewAfter.manual, false)
  assert.deepEqual(viewAfter.entries.map((entry) => entry.path), ['notes/a3'])
})
