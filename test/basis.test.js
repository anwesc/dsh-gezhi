import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  basisLabel,
  buildReviewPrompt,
  checkBasis,
  parseBasis,
  parseReview,
  pickChecks,
} from '../src/basis.js'

const repo = () => mkdtempSync(join(tmpdir(), 'personality-basis-'))

test('basis: 依据指针丢掉行号、留下路径和符号', () => {
  assert.deepEqual(
    (({ path, symbol }) => ({ path, symbol }))(parseBasis('src/memory.js:82#strengthOf', { at: 1 })),
    { path: 'src/memory.js', symbol: 'strengthOf' },
  )
  assert.equal(parseBasis('src/config.js:12-14').path, 'src/config.js')
  assert.equal(parseBasis('src/config.js').symbol, undefined)
  assert.equal(parseBasis('以后先跑测试再提交'), null, '写成一句话的不算指针')
  assert.equal(parseBasis(''), null)
  assert.equal(basisLabel({ path: 'a.js', symbol: 'f' }), 'a.js#f')
  assert.equal(basisLabel({ path: 'a.js' }), 'a.js')
})

test('basis: 文件不在 / 符号没了 / 改过了 三种信号', () => {
  const dir = repo()
  const file = join(dir, 'mod.js')
  writeFileSync(file, 'export function alpha() {}\n', 'utf8')
  const old = { path: 'mod.js', symbol: 'alpha', at: Date.now() - 60_000, repo: dir }
  assert.equal(checkBasis({ basis: old }).state, 'changed', 'mtime 比 at 新，算改过')
  assert.equal(checkBasis({ basis: { ...old, at: Date.now() + 60_000 } }).state, 'ok')
  assert.equal(checkBasis({ basis: { ...old, symbol: 'beta' } }).state, 'gone')
  assert.equal(checkBasis({ basis: { ...old, path: 'nope.js' } }).state, 'missing')
  assert.deepEqual(checkBasis({}), { state: 'none' })
})

test('无仓库的旧相对依据不借用进程目录，也不占用后台核对名额', () => {
  const legacy = { basis: { path: 'package.json' } }
  const bound = { basis: { path: 'package.json', repo: process.cwd() } }
  assert.equal(checkBasis(legacy).state, 'none')
  assert.deepEqual(pickChecks({ pages: { legacy, bound } }, Date.now(), { requireBound: true, maxPerCheck: 1 }), [bound])
})

test('basis: 只挑可见、有依据、不是刚写的页', () => {
  const now = Date.now()
  const state = {
    pages: {
      'a/fresh': { path: 'a/fresh', basis: { path: 'x.js', at: now } },
      'a/old': { path: 'a/old', basis: { path: 'y.js', at: now - 86_400_000 }, basisCheckedAt: 0 },
      'a/gone': { path: 'a/gone', basis: { path: 'z.js', at: now - 86_400_000 }, forgottenAt: '2026-01-01' },
      'a/none': { path: 'a/none' },
    },
  }
  const picked = pickChecks(state, now, { minAgeMinutes: 30 })
  assert.deepEqual(picked.map((page) => page.path), ['a/old'])
})

test('basis: 复核只要一行结论，update 带新指针', () => {
  assert.deepEqual(parseReview('keep'), { decision: 'keep' })
  assert.equal(parseReview('- drop: 改成手动打 tag 了').decision, 'drop')
  assert.equal(parseReview('drop: 改成手动打 tag 了').why, '改成手动打 tag 了')
  const updated = parseReview('update: server/app.py#needs_confirm')
  assert.equal(updated.decision, 'update')
  assert.equal(updated.basis.path, 'server/app.py')
  assert.equal(updated.basis.symbol, 'needs_confirm')
  assert.equal(parseReview('update: 我不确定').decision, 'unsure', 'update 后面不是指针就不算数')
  assert.equal(parseReview('想了半天').decision, 'unsure')
})

test('basis: 复核提示词把原依据和现状都摆出来', () => {
  const { system, user } = buildReviewPrompt(
    { title: 'btctl 预检', content: '动作前要 needs_confirm' },
    { state: 'gone', label: 'server/main.py#needs_confirm', snippet: 'def confirm():\n    pass' },
  )
  assert.match(system, /只根据给出的代码判断/)
  assert.match(user, /btctl 预检/)
  assert.match(user, /server\/main\.py#needs_confirm/)
  assert.match(user, /找不到原来那个符号/)
  assert.match(user, /def confirm/)
})
