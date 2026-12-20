import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { appendEvent, makeEvent, scanEvents } from '../src/journal.js'
import { applyEvent, emptyState } from '../src/replay.js'
import { memoryIndex } from '../src/memory.js'
import { pageScope } from '../src/scope.js'
import { loadState } from '../src/store.js'
import { buildUnfoldEvent, unfoldCandidates } from '../src/unfold.js'
import { runUnfold } from '../scripts/unfold-legacy-digests.mjs'

const DAY = new Date('2026-12-01T10:00:00+08:00')
const NOW = new Date('2026-12-20T10:00:00+08:00')
const MIXED = ['projects/sdk/old', 'worklog/2026-12-01/sdk', 'projects/other/old', 'notes/pref']

function pageEvent(path) {
  return makeEvent('page', 'dev-a', { path, title: path, content: `${path} 的正文`, salience: 1 }, DAY)
}

function foldedState() {
  const state = emptyState()
  for (const path of MIXED) applyEvent(state, pageEvent(path))
  applyEvent(state, makeEvent('fold', 'dev-a', {
    into: 'digest/mix', from: MIXED, title: '旧摘要', content: '- 旧摘要', gist: '旧摘要',
    tags: ['sdk'], salience: 2, source: 'digest',
  }, DAY))
  return state
}

test('unfold：摘要软删、来源恢复，重复事件不再生效', () => {
  const state = foldedState()
  assert.equal(pageScope(state.pages['digest/mix'], state.pages).scope, 'global')
  assert.equal(state.pages['projects/sdk/old'].supersededBy, 'digest/mix')

  const candidates = unfoldCandidates(state)
  assert.deepEqual(candidates.map((item) => item.path), ['digest/mix'])
  assert.deepEqual(candidates[0].sources.map((item) => item.path).sort(), [...MIXED].sort())
  assert.deepEqual(candidates[0].scopes.sort(), ['global', 'workspace:legacy:other', 'workspace:legacy:sdk'])

  const event = buildUnfoldEvent(candidates[0], 'dev-a', NOW)
  assert.equal(applyEvent(state, event), true)
  assert.equal(state.pages['digest/mix'].forgottenAt, event.at)
  for (const path of MIXED) {
    assert.equal(state.pages[path].supersededBy, null)
    assert.equal(state.pages[path].forgottenAt, null)
  }
  assert.equal(unfoldCandidates(state).length, 0)
  assert.equal(applyEvent(state, event), false)

  const index = memoryIndex(state, NOW.getTime(), '', { cwd: 'D:\\work\\sdk\\src' })
  const selected = index.selected.map((item) => item.path)
  assert.ok(selected.includes('projects/sdk/old'))
  assert.ok(selected.includes('worklog/2026-12-01/sdk'))
  assert.ok(!selected.includes('digest/mix'))
  assert.ok(!selected.includes('projects/other/old'))
})

test('unfoldCandidates：真正的全局摘要和纯工作区摘要都不动', () => {
  const state = emptyState()
  for (const path of ['notes/a', 'notes/b']) applyEvent(state, pageEvent(path))
  for (const path of ['projects/sdk/a', 'projects/sdk/b']) applyEvent(state, pageEvent(path))
  applyEvent(state, makeEvent('fold', 'dev-a', {
    into: 'digest/all-global', from: ['notes/a', 'notes/b'], title: '全局', content: '- 全局',
  }, DAY))
  applyEvent(state, makeEvent('fold', 'dev-a', {
    into: 'digest/only-sdk', from: ['projects/sdk/a', 'projects/sdk/b'], title: 'SDK', content: '- SDK',
  }, DAY))
  assert.equal(pageScope(state.pages['digest/all-global'], state.pages).scope, 'global')
  assert.equal(pageScope(state.pages['digest/only-sdk'], state.pages).scope, 'workspace')
  assert.deepEqual(unfoldCandidates(state), [])
})

test('runUnfold：追加 unfold、刷新缓存，重复执行幂等', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personality-unfold-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const path of MIXED) appendEvent(dir, 'dev-a', pageEvent(path))
  appendEvent(dir, 'dev-a', makeEvent('fold', 'dev-a', {
    into: 'digest/mix', from: MIXED, title: '旧摘要', content: '- 旧摘要', gist: '旧摘要',
    tags: ['sdk'], salience: 2, source: 'digest',
  }, DAY))

  const preview = runUnfold(dir, { deviceId: 'dev-a', now: NOW })
  assert.equal(preview.applied, false)
  assert.equal(preview.candidates.length, 1)
  assert.equal(scanEvents(dir).events.filter((event) => event.kind === 'unfold').length, 0)

  const first = runUnfold(dir, { deviceId: 'dev-a', apply: true, now: NOW })
  assert.equal(first.applied, true)
  assert.equal(first.appended, 1)
  assert.equal(scanEvents(dir).events.filter((event) => event.kind === 'unfold').length, 1)

  const { state, cached } = loadState(dir)
  assert.equal(cached, true, 'runUnfold 应该已经把 state 缓存刷到新 journal 的戳')
  assert.equal(state.pages['digest/mix'].forgottenAt, first.events[0].at)
  assert.equal(state.pages['projects/sdk/old'].supersededBy, null)

  const second = runUnfold(dir, { deviceId: 'dev-a', apply: true, now: NOW })
  assert.equal(second.appended, 0)
  assert.equal(second.candidates.length, 0)
  assert.equal(scanEvents(dir).events.filter((event) => event.kind === 'unfold').length, 1)
})
