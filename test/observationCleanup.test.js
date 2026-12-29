import test from 'node:test'
import assert from 'node:assert/strict'

import { OBSERVATION_CLEANUP, observationSimilarity, planObservationCleanup } from '../src/observationCleanup.js'

const NOW = new Date('2026-12-29T12:00:00+08:00').getTime()

const item = (key, value, extra = {}) => ({
  key,
  value,
  confidence: 0.45,
  evidence: '一条原话证据',
  updatedAt: '2026-12-20T10:00:00+08:00',
  ...extra,
})

test('observationCleanup: 相似正文去重，留下更可信的一条，只动低置信度', () => {
  const state = {
    observations: {
      界面组织原则: item('界面组织原则', '认为概览页只应放只读内容，可修改的文件和卡片要放回各自所属的页签'),
      界面结构偏好: item('界面结构偏好', '认为可修改的卡片不该放在概览页，概览只应放只读内容，能改的应回到所属页签'),
      已验证: item('已验证', '知道用中文回答', { confidence: 0.8 }),
      重复的确定项: item('重复的确定项', '知道用中文回答'),
    },
  }
  assert.ok(
    observationSimilarity(state.observations.界面组织原则.value, state.observations.界面结构偏好.value)
      >= OBSERVATION_CLEANUP.similarAt,
  )
  const plan = planObservationCleanup(state, NOW)
  assert.deepEqual(plan.drops, [
    { key: '界面组织原则', reason: 'duplicate', mergedInto: '界面结构偏好' },
    { key: '重复的确定项', reason: 'duplicate', mergedInto: '已验证' },
  ])
  assert.ok(!plan.drops.some((drop) => drop.key === '已验证'), '较确定的观察不自动删')
  assert.ok(!plan.drops.some((drop) => drop.key === '界面结构偏好'))
})

test('observationCleanup: 低置信度长期无新原话才过期，较确定或新鲜的不动', () => {
  const staleAt = '2026-10-01T10:00:00+08:00'
  const state = {
    observations: {
      陈旧猜测: item('陈旧猜测', '喜欢早上开会', { updatedAt: staleAt }),
      陈旧事实: item('陈旧事实', '日常使用深色主题', { confidence: 0.8, updatedAt: staleAt }),
      新鲜猜测: item('新鲜猜测', '周末常去爬山', { updatedAt: '2026-12-28T10:00:00+08:00' }),
    },
  }
  assert.deepEqual(planObservationCleanup(state, NOW).drops, [{ key: '陈旧猜测', reason: 'stale' }])
  assert.deepEqual(planObservationCleanup(state, NOW, { enabled: false }).drops, [])
  assert.deepEqual(planObservationCleanup(state, NOW, { staleDays: 0 }).drops, [], '0 表示不按时间清理')
})

test('observationCleanup: 一次清理有条数上限，优先去重再去过期', () => {
  const staleAt = '2026-10-01T10:00:00+08:00'
  const state = {
    observations: {
      a1: item('a1', '每天先看邮件再开始工作', { updatedAt: staleAt }),
      a2: item('a2', '常常先跑测试再提交代码', { updatedAt: staleAt }),
      a3: item('a3', '习惯把临时脚本放在草稿目录', { updatedAt: staleAt }),
      b1: item('b1', '每天先看邮件再开始工作，顺序固定'),
      b2: item('b2', '常常先跑测试再提交代码，顺序固定'),
    },
  }
  const capped = planObservationCleanup(state, NOW, { maxPerRun: 2 })
  assert.equal(capped.drops.length, 2)
  assert.ok(capped.drops.every((drop) => drop.reason === 'duplicate'), '去重排在过期前面')
  assert.equal(capped.drops[0].key, 'a1')
  assert.equal(capped.drops[0].mergedInto, 'b1')
  assert.equal(capped.drops[1].key, 'a2')
  assert.equal(capped.drops[1].mergedInto, 'b2')
})
