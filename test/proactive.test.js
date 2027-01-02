import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  PROACTIVE,
  ProactiveNudge,
  buildRecallMessage,
  claimProactiveLock,
  isWithinTimeWindow,
  parseTimeWindow,
  pickRecallPage,
} from '../src/proactive.js'
import { DEFAULT_CONFIG } from '../src/config.js'
import { createUsageLedger } from '../src/wire/usageLedger.js'

const at = (iso) => new Date(iso)
const NOW = at('2026-11-10T12:00:00+08:00').getTime()

test('主动开口默认值：60–120 分钟、会话结束后安静 10 分钟、重提间隔 7 天、每日 2 次、09:00–23:00', () => {
  const value = DEFAULT_CONFIG.proactive
  assert.equal(value.minMinutes, 60)
  assert.equal(value.maxMinutes, 120)
  assert.equal(value.quietMinutes, 10)
  assert.equal(value.rementionDays, 7)
  assert.equal(value.maxPerSession, 0)
  assert.equal(value.maxPerDay, 2)
  assert.equal(value.timeWindow, '09:00-23:00')
  assert.equal(PROACTIVE.timeWindow, value.timeWindow)
})

function page(overrides = {}) {
  return {
    path: 'people/laoda',
    title: '老大',
    content: '程序员，爱打游戏',
    gist: '写代码为生',
    tags: ['老大'],
    salience: 1,
    subject: 'self',
    at: '2026-11-01T00:00:00+08:00',
    updatedAt: '2026-11-01T00:00:00+08:00',
    recallCount: 0,
    lastRecallAt: null,
    ...overrides,
  }
}

function stateWith(...pages) {
  return { pages: Object.fromEntries(pages.map((p) => [p.path, page(p)])) }
}

test('pickRecallPage：挑强度够、最久没被想起的一条；太弱/已忘/用户模型都不提', () => {
  const state = stateWith(
    page({ path: 'events/job', title: '换工作', salience: 1, lastRecallAt: '2026-11-08T00:00:00+08:00' }),
    page({ path: 'events/trip', title: '旅行', salience: 1, lastRecallAt: null }),
    page({ path: 'events/weak', title: '很久以前的小事', salience: 3, updatedAt: '2026-01-01T00:00:00+08:00' }),
    page({ path: 'user/habit', title: '熬夜', subject: 'user', salience: 1 }),
    page({ path: 'events/gone', title: '忘了', salience: 1, forgottenAt: '2026-11-02T00:00:00+08:00' }),
  )
  const picked = pickRecallPage(state, NOW, { minStrength: 0.35, rementionDays: 14, memory: { halfLifeDays: 21 } })
  assert.equal(picked?.path, 'events/trip', '同样强时优先从没提过的')
})

test('pickRecallPage：刚提过的不再提；全都不合适时返回 null', () => {
  const state = stateWith(page({ path: 'people/laoda', lastRecallAt: '2026-11-09T00:00:00+08:00' }))
  assert.equal(pickRecallPage(state, NOW, { minStrength: 0.1, rementionDays: 14 }), null)
  assert.equal(pickRecallPage({ pages: {} }, NOW, { minStrength: 0.1 }), null)
})

test('buildRecallMessage：带标题和摘要，source 是本插件', () => {
  const msg = buildRecallMessage(page({ title: '换工作', gist: '上个月在纠结要不要跳' }), { name: '大肥鱼', userCall: '老大' })
  assert.match(msg.id, /^personality-recall-/)
  assert.equal(msg.role, 'user')
  assert.equal(msg.source.kind, 'plugin:personality')
  const text = msg.content[0].text
  assert.match(text, /大肥鱼主动想起/)
  assert.match(text, /换工作/)
  assert.match(text, /上个月在纠结要不要跳/)
  assert.match(text, /不要编/)
})

test('claimProactiveLock：别人占着就让一让，自己可以续，冷却 0 直接放行', () => {
  const dir = mkdtempSync(join(tmpdir(), 'personality-proactive-'))
  const lockPath = join(dir, 'proactive-cooldown.json')
  try {
    assert.equal(claimProactiveLock({ path: lockPath, speaker: 'memory', cooldownSeconds: 180, now: NOW }).ok, true)
    const save = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.deepEqual(save, { version: 1, speaker: 'memory', at: NOW })

    const deferred = claimProactiveLock({ path: lockPath, speaker: 'personality', cooldownSeconds: 180, now: NOW + 30_000 })
    assert.equal(deferred.ok, false)
    assert.equal(deferred.deferredBy, 'memory')

    assert.equal(claimProactiveLock({ path: lockPath, speaker: 'memory', cooldownSeconds: 180, now: NOW + 60_000 }).ok, true)
    assert.equal(claimProactiveLock({ path: lockPath, speaker: 'personality', cooldownSeconds: 0, now: NOW + 60_000 }).ok, true)
    assert.equal(claimProactiveLock({ path: lockPath, speaker: 'personality', cooldownSeconds: 180, now: NOW + 241_000 }).ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function fakeAgent(overrides = {}) {
  const sent = []
  const agent = {
    id: 'agent-1',
    status: 'idle',
    inbox: { nextStep: [] },
    ctx: { on: () => () => {} },
    followup: (msg) => sent.push(msg),
    ...overrides,
  }
  return { agent, sent }
}

function nudgeFor(agent, extra = {}) {
  const calls = []
  const nudge = new ProactiveNudge(agent, {
    readConfig: () => ({
      ...PROACTIVE,
      minMinutes: 10,
      maxMinutes: 20,
      maxPerSession: 2,
      timeWindow: '',
      cooldownSeconds: 0,
      minStrength: 0.1,
      ...extra.config,
    }),
    getState: () =>
      stateWith(
        page({ path: 'events/job', title: '换工作', salience: 1 }),
        page({ path: 'people/cat', title: '猫', salience: 1, lastRecallAt: '2026-11-09T00:00:00+08:00' }),
      ),
    record: (event) => calls.push(event),
    tracker: { shouldInject: () => true },
    lockPath: undefined,
    logger: { info() {}, warn() {} },
    ...extra,
  })
  return { nudge, calls }
}

test('主动开口：本机跨会话、重启共享每日次数，0 不限，跨日重置，不占后台额度', t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'gezhi-daily-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  let clock = NOW
  const open = () => createUsageLedger({ dataDir, now: () => clock })
  assert.equal(open().claimProactive(2, () => ({ ok: false })).ok, false)
  function run(maxPerDay = 2) {
    const { agent, sent } = fakeAgent()
    const { nudge } = nudgeFor(agent, { now: () => clock, claimDaily: open().claimProactive, config: { maxPerDay } })
    nudge.nextAt = clock
    nudge.onTurnStopped()
    return sent.length
  }
  assert.deepEqual([run(), run(), run(), run(0)], [1, 1, 0, 1])
  assert.equal(open().snapshot().trend.at(-1).auto, 0)
  clock += 86400000
  assert.equal(run(), 1)
})

test('ProactiveNudge：第一个空闲点只校准节奏，不立刻开口', () => {
  const { agent, sent } = fakeAgent()
  const { nudge } = nudgeFor(agent)
  nudge.onTurnStopped()
  assert.equal(sent.length, 0)
  assert.ok(nudge.nextAt > Date.now())
  nudge.dispose()
})

test('parseTimeWindow：空=全天；补零规范化，支持多段、波浪线和 Unicode 横线', () => {
  assert.deepEqual(parseTimeWindow(''), { ok: true, value: '', windows: [] })
  assert.deepEqual(parseTimeWindow('  '), { ok: true, value: '', windows: [] })
  assert.deepEqual(parseTimeWindow('9:00~12:30, 14:00-18:00'), {
    ok: true,
    value: '09:00-12:30,14:00-18:00',
    windows: [{ start: 540, end: 750 }, { start: 840, end: 1080 }],
  })
  for (const bad of ['24:00-01:00', '09:60-10:00', '09:00', 'abc', '09:00-']) {
    assert.equal(parseTimeWindow(bad).ok, false, bad)
  }
})

test('isWithinTimeWindow：起含止不含，多段取并集，跨午夜看「或」，写错不放行', () => {
  const local = (hours, minutes) => new Date(2026, 10, 10, hours, minutes, 0).getTime()
  assert.equal(isWithinTimeWindow('', local(3, 0)), true)
  assert.equal(isWithinTimeWindow('09:00-23:00', local(8, 59)), false)
  assert.equal(isWithinTimeWindow('09:00-23:00', local(9, 0)), true)
  assert.equal(isWithinTimeWindow('09:00-23:00', local(22, 59)), true)
  assert.equal(isWithinTimeWindow('09:00-23:00', local(23, 0)), false)
  assert.equal(isWithinTimeWindow('09:00-12:00, 14:00-18:00', local(13, 0)), false)
  assert.equal(isWithinTimeWindow('09:00-12:00, 14:00-18:00', local(15, 0)), true)
  assert.equal(isWithinTimeWindow('22:00-06:00', local(21, 59)), false)
  assert.equal(isWithinTimeWindow('22:00-06:00', local(22, 0)), true)
  assert.equal(isWithinTimeWindow('22:00-06:00', local(5, 59)), true)
  assert.equal(isWithinTimeWindow('22:00-06:00', local(6, 0)), false)
  assert.equal(isWithinTimeWindow('00:00-00:00', local(3, 0)), true)
  assert.equal(isWithinTimeWindow('写错了', local(12, 0)), false)
})

test('ProactiveNudge：只在启用时段内开口，时段外不建立计时', () => {
  const local = (hours, minutes) => new Date(2026, 10, 10, hours, minutes, 0).getTime()
  let now = local(3, 0)
  const { agent, sent } = fakeAgent()
  const { nudge } = nudgeFor(agent, { now: () => now, config: { timeWindow: '09:00-23:00' } })
  nudge.onTurnStopped()
  assert.equal(sent.length, 0)
  assert.equal(nudge.nextAt, 0, '时段外不校准节奏')
  nudge.nextAt = now - 1
  nudge.onTurnStopped()
  assert.equal(sent.length, 0, '已到点但不在时段里也不开口')
  now = local(9, 0)
  nudge.onTurnStopped()
  assert.equal(sent.length, 1, '进入时段且已到点就开口')
  nudge.dispose()
})

test('ProactiveNudge：到点后开口一次并记账，不会连着刷', () => {
  const { agent, sent } = fakeAgent()
  const { nudge, calls } = nudgeFor(agent)
  nudge.nextAt = Date.now() - 1
  nudge.onTurnStopped()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].source.kind, 'plugin:personality')
  assert.equal(calls[0]?.kind, 'recall')
  assert.equal(calls[0]?.via, 'proactive')
  assert.equal(nudge.sent, 1)

  nudge.onTurnStopped()
  assert.equal(sent.length, 1, '刚说完不会再刷一条')
  nudge.dispose()
})

test('ProactiveNudge：忙、inbox 有下一步、超上限、agent 已死时都不开口', () => {
  {
    const { agent, sent } = fakeAgent({ status: 'working' })
    const { nudge } = nudgeFor(agent)
    nudge.nextAt = Date.now() - 1
    nudge.onTurnStopped()
    assert.equal(sent.length, 0, '忙的时候不插话')
    nudge.dispose()
  }
  {
    const { agent, sent } = fakeAgent({ inbox: { nextStep: [{}] } })
    const { nudge } = nudgeFor(agent)
    nudge.nextAt = Date.now() - 1
    nudge.onTurnStopped()
    assert.equal(sent.length, 0, '还有排队的下一步时不算空闲')
    nudge.dispose()
  }
  {
    const { agent, sent } = fakeAgent()
    const { nudge } = nudgeFor(agent, { config: { maxPerSession: 1 } })
    nudge.nextAt = Date.now() - 1
    nudge.onTurnStopped()
    nudge.nextAt = Date.now() - 1
    nudge.onTurnStopped()
    assert.equal(sent.length, 1, '一次会话有上限')
    nudge.dispose()
  }
  {
    const { agent, sent } = fakeAgent()
    const { nudge } = nudgeFor(agent, { agents: { get: () => undefined } })
    nudge.nextAt = Date.now() - 1
    nudge.onTurnStopped()
    assert.equal(sent.length, 0, 'agent 已经不在 roots 里就闭嘴')
    assert.equal(nudge.disposed, true)
  }
})

test('ProactiveNudge：会话被单独关掉时闭嘴', () => {
  const { agent, sent } = fakeAgent()
  const { nudge } = nudgeFor(agent, { isEnabled: () => false })
  nudge.nextAt = Date.now() - 1
  nudge.onTurnStopped()
  assert.equal(sent.length, 0)
  nudge.dispose()
})

test('ProactiveNudge：上限填 0 表示不限', () => {
  const { agent, sent } = fakeAgent()
  const { nudge } = nudgeFor(agent, { config: { maxPerSession: 0 } })
  for (let i = 0; i < 3; i++) {
    nudge.nextAt = Date.now() - 1
    nudge.onTurnStopped()
  }
  assert.equal(sent.length, 3, '0 不受会话上限约束')
  nudge.dispose()
})

test('ProactiveNudge：没有合适记忆时保持沉默', () => {
  const { agent, sent } = fakeAgent()
  const { nudge } = nudgeFor(agent, { getState: () => ({ pages: {} }) })
  nudge.nextAt = Date.now() - 1
  nudge.onTurnStopped()
  assert.equal(sent.length, 0)
  nudge.dispose()
})

test('pickRecallPage：默认重提间隔 7 天', () => {
  const recent = new Date(NOW - 6 * 86400000).toISOString()
  const old = new Date(NOW - 8 * 86400000).toISOString()
  assert.equal(pickRecallPage(stateWith(page({ path: 'a', lastRecallAt: recent })), NOW, { minStrength: 0.1 }), null)
  assert.equal(pickRecallPage(stateWith(page({ path: 'a', lastRecallAt: old })), NOW, { minStrength: 0.1 })?.path, 'a')
})

function trackedAgent() {
  const handlers = new Map()
  const { agent, sent } = fakeAgent({
    ctx: {
      on: (name, fn) => {
        handlers.set(name, fn)
        return () => handlers.delete(name)
      },
    },
  })
  return { agent, sent, handlers }
}

test('ProactiveNudge：会话刚结束时先安静 quietMinutes，安静满才允许开口', (t) => {
  let now = NOW
  const { agent, sent, handlers } = trackedAgent()
  const { nudge } = nudgeFor(agent, { now: () => now })
  nudge.start()
  t.after(() => nudge.dispose())
  nudge.nextAt = now - 1
  handlers.get('agent/inbox/inserted')({ message: { source: { kind: 'user' } } })
  now += 5 * 60000
  nudge.onTurnStopped()
  assert.equal(sent.length, 0, '安静不满默认 10 分钟不开口')
  now += 6 * 60000
  nudge.onTurnStopped()
  assert.equal(sent.length, 1, '安静满 10 分钟后才开口')
})

test('ProactiveNudge：回合结束刷新安静计时，不会因计时过期而在会话一停就开口', (t) => {
  let now = NOW
  const { agent, sent, handlers } = trackedAgent()
  const { nudge } = nudgeFor(agent, { now: () => now })
  nudge.start()
  t.after(() => nudge.dispose())
  nudge.nextAt = now - 1
  handlers.get('agent/inbox/inserted')({ message: { source: { kind: 'user' } } })
  handlers.get('agent/turn-stopping')()
  assert.equal(sent.length, 0)
  now += 9 * 60000
  nudge.onTurnStopped()
  assert.equal(sent.length, 0)
  now += 2 * 60000
  nudge.onTurnStopped()
  assert.equal(sent.length, 1)
})

test('ProactiveNudge：quietMinutes 可自定义，0 表示不额外等待', (t) => {
  let now = NOW
  const { agent, sent, handlers } = trackedAgent()
  const { nudge } = nudgeFor(agent, { now: () => now, config: { quietMinutes: 0 } })
  nudge.start()
  t.after(() => nudge.dispose())
  nudge.nextAt = now - 1
  handlers.get('agent/inbox/inserted')({ message: { source: { kind: 'user' } } })
  nudge.onTurnStopped()
  assert.equal(sent.length, 1)
})
