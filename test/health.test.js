import test from 'node:test'
import assert from 'node:assert/strict'

import { makeEvent } from '../src/journal.js'
import { fold } from '../src/replay.js'
import { buildHealth } from '../src/health.js'

const at = (iso) => new Date(iso)
const NOW = at('2026-11-01T12:00:00+08:00')

const page = (path, overrides = {}) => ({
  path,
  title: `页 ${path}`,
  content: `${path} 的正文`,
  gist: '',
  tags: [],
  salience: 2,
  ...overrides,
})

const stateOf = (events) => fold(events).state

test('health: 空记忆给满分，但不假装有东西', () => {
  const health = buildHealth(stateOf([]), NOW)
  assert.equal(health.score, 100)
  assert.equal(health.grade, '还没开始')
  assert.equal(health.checks.length, 1)
  assert.deepEqual(health.stale, [])
  assert.equal(health.size.pages, 0)
})

test('health: 新鲜、互链、索引没满时是健康', () => {
  const state = stateOf([
    makeEvent('page', 'dev', page('a', { links: ['b'] }), at('2026-10-30T10:00:00+08:00')),
    makeEvent('page', 'dev', page('b', { links: ['a'] }), at('2026-10-31T10:00:00+08:00')),
  ])
  const health = buildHealth(state, NOW)
  assert.equal(health.score, 100)
  assert.equal(health.grade, '健康')
  assert.ok(health.checks.every((check) => check.ok))
  assert.equal(health.freshness.today + health.freshness.week + health.freshness.month, 2)
})

test('health: 索引塞满、全是孤点、都是旧页时分数掉下来', () => {
  const events = []
  // 全局索引 120 字只装得下前几条，其余 19 条全在排队才谈得上「塞满」
  for (const path of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's']) {
    events.push(makeEvent('page', 'dev', page(path, { salience: 1 }), at('2025-01-01T10:00:00+08:00')))
  }
  for (let index = 0; index < 3; index += 1) {
    events.push(makeEvent('observation', 'dev', {
      key: `习惯${index}`,
      value: '说不准',
      evidence: '大概吧',
      confidence: 0.3,
    }, at('2025-01-01T10:00:00+08:00')))
  }
  const health = buildHealth(stateOf(events), NOW, { memory: { globalMaxChars: 120 } })
  const failed = health.checks.filter((check) => !check.ok).map((check) => check.id)
  assert.deepEqual(failed.sort(), ['fresh', 'index', 'links', 'observations'])
  assert.ok(health.score < 60)
  assert.equal(health.grade, '偏乱')
  assert.equal(health.stale.length, 0, 'salience 1 不衰减，不算该重读')
})

test('health: 旧但很弱的页才进「可以重读」，强页不进', () => {
  const state = stateOf([
    makeEvent('page', 'dev', page('old/weak', { salience: 3 }), at('2025-01-01T10:00:00+08:00')),
    makeEvent('page', 'dev', page('new/strong', { salience: 1 }), at('2026-10-30T10:00:00+08:00')),
  ])
  const health = buildHealth(state, NOW)
  assert.deepEqual(health.stale.map((item) => item.path), ['old/weak'])
  assert.equal(health.size.pages, 2)
  assert.ok(health.size.chars > 0)
})

test('health: 索引预算按每个工作区各算各的，不把所有工作区并进一个预算', () => {
  const events = []
  for (let index = 0; index < 3; index += 1) {
    for (const workspace of ['w1', 'w2']) {
      events.push(makeEvent('page', 'dev', page(`${workspace}-${index}`, {
        scope: 'workspace', workspace, salience: 1,
      }), at('2026-10-30T10:00:00+08:00')))
    }
  }
  const health = buildHealth(stateOf(events), NOW, { memory: { indexMaxChars: 100, globalMaxChars: 100 } })
  const index = health.checks.find((check) => check.id === 'index')
  assert.equal(index.ok, true)
  assert.match(index.detail, /2 条在排队/)
  assert.match(index.detail, /2 个工作区/)
})

test('health: 整理页只数可见的折叠页，已忘掉的不算进分子', () => {
  const events = []
  for (const path of ['n1', 'n2']) {
    events.push(makeEvent('page', 'dev', page(path, {
      links: [path === 'n1' ? 'n2' : 'n1'], salience: 1,
    }), at('2026-10-30T10:00:00+08:00')))
  }
  for (const path of ['s1', 's2', 's3', 's4']) {
    events.push(makeEvent('page', 'dev', page(path, { salience: 2 }), at('2026-10-20T10:00:00+08:00')))
  }
  events.push(makeEvent('fold', 'dev', {
    into: 'digest/old', from: ['s1', 's2'], title: '旧摘要', content: '- 旧摘要', source: 'rule',
  }, at('2026-10-25T10:00:00+08:00')))
  events.push(makeEvent('forget', 'dev', { path: 'digest/old', why: '测试' }, at('2026-10-26T10:00:00+08:00')))
  events.push(makeEvent('fold', 'dev', {
    into: 'digest/live', from: ['s3', 's4'], title: '在册摘要', content: '- 在册摘要', source: 'rule',
  }, at('2026-10-27T10:00:00+08:00')))

  const health = buildHealth(stateOf(events), NOW)
  const fold = health.checks.find((check) => check.id === 'fold')
  assert.match(fold.detail, /整理页 1\/3（33%）/, '2 条整理页里 1 条已忘，可见页共 3 条')
  assert.equal(fold.ok, true)
})

test('health: 用户模型低置信度但有原话不算病，缺原话或超量才提醒', () => {
  const observe = (key, confidence, evidence) => makeEvent('observation', 'dev', {
    key, value: `${key}的内容`, evidence, confidence,
  }, at('2026-10-30T10:00:00+08:00'))
  const base = [
    makeEvent('page', 'dev', page('n1', { links: ['n2'], salience: 1 }), at('2026-10-30T10:00:00+08:00')),
    makeEvent('page', 'dev', page('n2', { links: ['n1'], salience: 1 }), at('2026-10-30T10:00:00+08:00')),
  ]

  const healthy = buildHealth(stateOf([
    ...base,
    observe('习惯A', 0.45, '我习惯先给结论'),
    observe('习惯B', 0.45, '我不喜欢长回复'),
    observe('习惯C', 0.8, '我一般晚上写代码'),
  ]), NOW)
  const check = healthy.checks.find((item) => item.id === 'observations')
  assert.equal(check.ok, true, '首次观察 0.45 是常态，带原话就不扣分')
  assert.match(check.detail, /较确定 1 条（33%）/)
  assert.match(check.detail, /带原话 3\/3/)

  const bad = buildHealth(stateOf([...base, observe('猜的', 0.45, '大概吧')]), NOW)
    .checks.find((item) => item.id === 'observations')
  assert.equal(bad.ok, false, '原话不到 4 字不算证据')
  assert.match(bad.detail, /1 条没有合格原话/)

  const many = []
  for (let index = 0; index < 41; index += 1) {
    many.push(observe(`习惯${index}`, 0.45, `原话证据第${index}条`))
  }
  const bloated = buildHealth(stateOf([...base, ...many]), NOW)
    .checks.find((item) => item.id === 'observations')
  assert.equal(bloated.ok, false)
  assert.match(bloated.detail, /超过 40 条/)
})
