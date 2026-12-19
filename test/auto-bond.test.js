import test from 'node:test'
import assert from 'node:assert/strict'

import { makeEvent } from '../src/journal.js'
import { fold } from '../src/replay.js'
import { BOND, MEND, autoGrowBond, bondPolicy, checkBond } from '../src/bond.js'
import { DEFAULT_CONFIG } from '../src/config.js'
import { EDITABLE } from '../src/settings.js'
import { createBondSettler } from '../src/wire/bondGrowth.js'

const T0 = Date.parse('2026-02-01T00:00:00.000Z')
const DAY = 86400000
const evidence = '你这次真的让我失望了'

function seeded({ turns = 0, startAt = T0 } = {}) {
  const events = [makeEvent('seed', 'dev-x', { name: '阿鱼', userCall: '老大' }, new Date(startAt))]
  for (let i = 0; i < turns; i += 1) {
    events.push(makeEvent('affect', 'dev-x', { signal: { v: 0.1, e: 0.1, t: 0 }, role: 'user' }, new Date(startAt + i + 1)))
  }
  return events
}

function stateOf(events) {
  return fold(events).state
}

test('bond: 默认升级门槛是 20 轮 + 2 天，可在白名单中配置', () => {
  assert.equal(BOND.minTurnsPerLevel, 20)
  assert.equal(BOND.minDaysPerLevel, 2)
  assert.deepEqual(DEFAULT_CONFIG.bond, { autoGrow: true, minTurnsPerLevel: 20, minDaysPerLevel: 2 })
  for (const key of ['bond.autoGrow', 'bond.minTurnsPerLevel', 'bond.minDaysPerLevel']) {
    assert.ok(EDITABLE[key], `EDITABLE 缺少 ${key}`)
  }
  assert.deepEqual(bondPolicy({ minTurnsPerLevel: -1, minDaysPerLevel: 'x' }), {
    autoGrow: true,
    minTurnsPerLevel: 20,
    minDaysPerLevel: 2,
  })
  assert.deepEqual(bondPolicy({ autoGrow: false, minTurnsPerLevel: 5, minDaysPerLevel: 0.5 }), {
    autoGrow: false,
    minTurnsPerLevel: 5,
    minDaysPerLevel: 0.5,
  })
})

test('bond: autoGrowBond 只在轮次和天数都达标时生成 up 事件', () => {
  assert.equal(autoGrowBond(stateOf(seeded({ turns: 19 })), T0 + 10 * DAY), null)
  const ready = stateOf(seeded({ turns: 20 }))
  assert.equal(autoGrowBond(ready, T0 + 2 * DAY - 1), null, '差 1ms 都不算够天数')

  const event = autoGrowBond(ready, T0 + 2 * DAY)
  assert.ok(event)
  assert.equal(event.kind, 'bond')
  assert.equal(event.action, 'up')
  assert.equal(event.auto, true)
  assert.match(event.gist, /20 轮/)

  assert.equal(autoGrowBond(ready, T0 + 2 * DAY, { autoGrow: false }), null, '关闭自动成长后不生成')
  assert.ok(autoGrowBond(stateOf(seeded({ turns: 10 })), T0 + 2 * DAY, { minTurnsPerLevel: 10, minDaysPerLevel: 2 }))
  assert.equal(autoGrowBond(stateOf(seeded({ turns: 10 })), T0 + 2 * DAY - 1, { minTurnsPerLevel: 10, minDaysPerLevel: 2 }), null)
})

test('bond: checkBond(up) 接受设置里的自定义门槛', () => {
  const state = stateOf(seeded({ turns: 10 }))
  assert.equal(checkBond(state, { action: 'up', evidence }, T0 + DAY).code, 'too-soon')
  assert.equal(checkBond(state, { action: 'up', evidence }, T0 + DAY, { minTurnsPerLevel: 10, minDaysPerLevel: 1 }).ok, true)
  assert.equal(checkBond(state, { action: 'up', evidence }, T0 + DAY, { minTurnsPerLevel: 10, minDaysPerLevel: 2 }).code, 'too-soon')
})

test('bond: 结算器达标时写一条自动 up，下一轮重新计时不连续升级', () => {
  const events = seeded({ turns: 20 })
  let state = fold(events).state
  const record = (event) => {
    const { kind, when, ...payload } = event
    events.push(makeEvent(kind, 'dev-x', payload, when instanceof Date ? when : new Date()))
    state = fold(events).state
  }
  const settle = createBondSettler({
    cfg: { bond: { autoGrow: true, minTurnsPerLevel: 20, minDaysPerLevel: 2 } },
    refresh: () => ({ state }),
    record,
    log: {},
  })

  const event = settle(T0 + 2 * DAY)
  assert.ok(event)
  assert.equal(event.auto, true)
  assert.equal(state.bond.level, 1)
  assert.equal(state.bond.turnsAt, 20)
  assert.equal(Date.parse(state.bond.since), T0 + 2 * DAY)
  assert.equal(settle(T0 + 2 * DAY + 1000), null, '刚升级完，天数和轮次都重新开始算')

  let called = 0
  const off = createBondSettler({
    cfg: { bond: { autoGrow: false, minTurnsPerLevel: 0, minDaysPerLevel: 0 } },
    refresh: () => ({ state }),
    record: () => { called += 1 },
    log: {},
  })
  assert.equal(off(T0 + 10 * DAY), null)
  assert.equal(called, 0)
})

for (const action of ['mend', 'repair']) {
  test(`bond: ${action} 解开裂痕不会重置升级计时`, () => {
    const events = seeded({ turns: 40 })
    const upAt = T0 + 4 * DAY
    events.push(makeEvent('bond', 'dev-x', { action: 'up', why: '一起扛过事' }, new Date(upAt)))
    for (let i = 0; i < 20; i += 1) {
      events.push(makeEvent('affect', 'dev-x', { signal: { v: 0.1, e: 0.1, t: 0 }, role: 'user' }, new Date(upAt + 1000 + i)))
    }
    const riftAt = T0 + 5 * DAY
    events.push(makeEvent('bond', 'dev-x', { action: 'rift', why: '吵了一架' }, new Date(riftAt)))
    if (action === 'mend') {
      events.push(makeEvent('bond', 'dev-x', { action: 'mend', delta: MEND.riftHeat, why: 'apology:user', role: 'user' }, new Date(riftAt + 1000)))
    } else {
      events.push(makeEvent('bond', 'dev-x', { action: 'repair', why: '把话说开了' }, new Date(riftAt + 1000)))
    }
    const state = stateOf(events)
    assert.equal(state.bond.rift, null)
    assert.equal(Date.parse(state.bond.since), upAt)
    assert.equal(state.bond.turnsAt, 40)
    assert.equal(checkBond(state, { action: 'up', evidence }, T0 + 6 * DAY).ok, true)
    assert.ok(autoGrowBond(state, T0 + 6 * DAY))
  })
}
