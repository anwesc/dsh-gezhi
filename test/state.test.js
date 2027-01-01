import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { appendEvent, makeEvent, scanEvents } from '../src/journal.js'
import { applyEvent, emptyState, fold, intimacyOf } from '../src/replay.js'
import { loadState, personaPaths, saveState, writeJsonAtomic } from '../src/store.js'
import { renderProfile, renderUserModel, writeProfile } from '../src/render.js'
import { buildInjection, seedInjection } from '../src/prompt.js'
import { personaName, userCall } from '../src/call.js'
import { band } from '../src/mood.js'

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), 'persona-state-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const at = (iso) => new Date(iso)

test('replay: 空状态=出生前，seed 之后才 active', () => {
  const empty = emptyState()
  assert.equal(empty.phase, 'seed')
  assert.equal(empty.profile.name, null)

  const { state } = fold([
    makeEvent('seed', 'dev-a', { name: '阿鱼', gender: '女', userCall: '老大' }, at('2026-11-01T10:00:00+08:00')),
  ])
  assert.equal(state.phase, 'active')
  assert.equal(state.profile.name, '阿鱼')
  assert.equal(state.profile.userCall, '老大')
})

test('replay: affect 推心情、只数用户轮次；非法事件被跳过', () => {
  const events = [
    makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00')),
    makeEvent('affect', 'dev-a', { signal: { v: -1, e: 0, t: 0.5 }, role: 'user' }, at('2026-11-01T10:05:00+08:00')),
    makeEvent('affect', 'dev-a', { signal: { v: 0, e: 0, t: 0 }, role: 'assistant' }, at('2026-11-01T10:06:00+08:00')),
    makeEvent('affect', 'dev-a', { signal: { v: 'x' } }, at('2026-11-01T10:07:00+08:00')),
    { id: 'bad-1', at: 'not-a-date', kind: 'affect' },
  ]
  const { state, diagnostics } = fold(events)
  assert.equal(diagnostics.applied, 3)
  assert.equal(diagnostics.skipped, 2)
  assert.equal(state.stats.userTurns, 1)
  assert.ok(state.mood.v < 0.5, `mood.v=${state.mood.v}`)
})

test('replay: 成长有阻力，跨刻度写里程碑', () => {
  const events = [makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00'))]
  for (let i = 0; i < 12; i += 1) {
    const hour = String(i + 1).padStart(2, '0')
    events.push(makeEvent('growth', 'dev-a', { axis: 'warmth', delta: 0.03, evidence: [{ sessionId: 's', seq: i }] }, at(`2026-11-02T${hour}:00:00+08:00`)))
  }
  const { state } = fold(events)
  assert.ok(state.traits.warmth.v > 0.65, `warmth=${state.traits.warmth.v}`)
  assert.ok(state.traits.warmth.v < 0.5 + 12 * 0.03, '应当小于线性累加（有阻力）')
  assert.ok(state.milestones.some((m) => m.step === 0.6))
  assert.ok(state.milestones.some((m) => m.step === 0.7))
})

test('replay: reset all 回到出生前', () => {
  const { state } = fold([
    makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00')),
    makeEvent('growth', 'dev-a', { axis: 'rigor', delta: 0.03 }, at('2026-11-02T10:00:00+08:00')),
    makeEvent('affect', 'dev-a', { signal: { v: 0.5, e: 0.3, t: 0 }, role: 'user', why: ['chat'] }, at('2026-11-02T10:30:00+08:00')),
    makeEvent('episode', 'dev-a', { id: 'ep-1', startAt: '2026-11-02T10:00:00+08:00', title: '旧情节' }, at('2026-11-02T11:00:00+08:00')),
    makeEvent('reset', 'dev-a', { scope: 'all' }, at('2026-11-03T10:00:00+08:00')),
  ])
  assert.equal(state.phase, 'seed')
  assert.equal(state.profile.name, null)
  assert.equal(state.traits.rigor.v, 0.5)
  assert.equal(state.stats.userTurns, 0, '轮次门槛不继承旧人生')
  assert.equal(state.stats.seededAt, null)
  assert.deepEqual(state.episodes, {}, '旧情节不再召回')
  assert.ok(state.intimacy < 0.2, `亲密度应回到起点，实际 ${state.intimacy}`)
})

test('replay: 亲密度随轮次上升但有上限', () => {
  const state = emptyState()
  state.stats.userTurns = 0
  assert.ok(intimacyOf(state) <= 0.16)
  state.stats.userTurns = 500
  state.stats.seededAt = '2026-01-01T00:00:00+08:00'
  state.stats.lastEventAt = '2026-06-01T00:00:00+08:00'
  assert.ok(intimacyOf(state) <= 0.9)
  assert.ok(intimacyOf(state) > 0.7)
})

test('store: 先重放、再命中缓存、journal 变了就重建', () => {
  const { dir, cleanup } = tmp()
  try {
    appendEvent(dir, 'dev-a', makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00')))
    const first = loadState(dir)
    assert.equal(first.rebuilt, true)
    saveState(dir, first.state, first.scan)

    const second = loadState(dir)
    assert.equal(second.cached, true)
    assert.equal(second.state.profile.name, '阿鱼')

    appendEvent(dir, 'dev-a', makeEvent('affect', 'dev-a', { signal: { v: 1, e: 0, t: 0 }, role: 'user' }, at('2026-11-01T11:00:00+08:00')))
    const third = loadState(dir)
    assert.equal(third.rebuilt, true)
    assert.equal(third.state.stats.userTurns, 1)
  } finally {
    cleanup()
  }
})

test('store: 原子写不留半截文件', () => {
  const { dir, cleanup } = tmp()
  try {
    const file = join(dir, 'nested', 'x.json')
    writeJsonAtomic(file, { ok: 1 })
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ok: 1 })
    assert.equal(personaPaths(dir).profile, join(dir, 'PERSONA.md'))
  } finally {
    cleanup()
  }
})

test('render: PERSONA.md 有人话、有六轴、标明派生', () => {
  const { state } = fold([
    makeEvent('seed', 'dev-a', { name: '阿鱼', userCall: '老大' }, at('2026-11-01T10:00:00+08:00')),
    makeEvent('affect', 'dev-a', { signal: { v: 0.5, e: 0.3, t: 0 }, role: 'user' }, at('2026-11-01T10:05:00+08:00')),
  ])
  const text = renderProfile(state, at('2026-11-01T10:10:00+08:00').getTime())
  assert.match(text, /^# 阿鱼/m)
  assert.match(text, /我称他「老大」/)
  assert.match(text, /温度/)
  assert.match(text, /依恋/)
  assert.match(text, /勿手改/)
})

test('prompt: 未出生给引导，出生后给档位行为', () => {
  const seed = buildInjection(emptyState())
  assert.match(seed, /persona_seed/)

  const { state } = fold([
    makeEvent('seed', 'dev-a', { name: '阿鱼', userCall: '老大' }, at('2026-11-01T10:00:00+08:00')),
  ])
  state.mood = { v: 0.3, e: 0.6, t: 0.2, at: at('2026-11-01T10:00:00+08:00').getTime(), mode: 'low' }
  const text = buildInjection(state, at('2026-11-01T10:00:00+08:00').getTime())
  assert.match(text, /你叫阿鱼/)
  assert.match(text, /心情/)
  assert.match(text, /不要复述/)
  assert.match(text, /不确定就说不确定/)
  assert.equal(band({ v: 0.3, e: 0.6, t: 0.2 }).id, 'low')
})

test('prompt: 写记忆是常驻准则，不靠临时提醒', () => {
  const { state } = fold([makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00'))])
  const text = buildInjection(state, Date.now(), {})
  assert.match(text, /怎么记/)
  assert.match(text, /persona_remember/)
  assert.match(text, /persona_observe/)
  assert.match(text, /别向对方宣布/)
  // 可关：配置项留口子，真不需要时整行去掉
  assert.ok(!buildInjection(state, Date.now(), { rememberRule: false }).includes('怎么记'))
})

test('prompt: 注入块不会长到失控', () => {
  const { state } = fold([makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00'))])
  assert.ok(buildInjection(state).length < 1200)
  assert.ok(seedInjection().length < 400)
})

test('render: PROFILE 分「我」和「关于老大」，USER.md 可单独拿走', () => {
  const { dir, cleanup } = tmp()
  try {
    const { state } = fold([
      makeEvent('seed', 'dev-a', { name: '阿鱼', userCall: '老大' }, at('2026-11-01T10:00:00+08:00')),
      makeEvent('page', 'dev-a', { path: 'self/job', title: '我的事', content: '我记得的事' }, at('2026-11-01T10:01:00+08:00')),
      makeEvent(
        'page',
        'dev-a',
        { path: 'people/laoda', subject: 'user', title: '老大', content: '爱打游戏', gist: '下班打游戏' },
        at('2026-11-01T10:02:00+08:00'),
      ),
      makeEvent(
        'observation',
        'dev-a',
        { key: '作息', value: '常熬夜写代码', evidence: '又是两点', confidence: 0.7 },
        at('2026-11-01T10:03:00+08:00'),
      ),
    ])
    const text = renderProfile(state, at('2026-11-01T10:10:00+08:00').getTime())
    assert.match(text, /## 关于老大/)
    assert.match(text, /观察 \*\*1\*\* 条/)
    assert.match(text, /下班打游戏/)
    assert.match(text, /单独一份：`USER\.md`/)

    writeProfile(dir, state, at('2026-11-01T10:10:00+08:00').getTime())
    assert.equal(personaPaths(dir).userModel, join(dir, 'USER.md'))
    const user = readFileSync(personaPaths(dir).userModel, 'utf8')
    assert.match(user, /# 关于老大/)
    assert.match(user, /> 阿鱼从对话里攒下的观察，可以单独拿走。/)
    assert.match(user, /## 观察/)
    assert.match(user, /常熬夜写代码/)
    assert.match(user, /原话「又是两点」/)
    assert.match(user, /爱打游戏/)
    assert.ok(!user.includes('我的事'), '人格记忆不能混进 USER.md')
    assert.match(readFileSync(personaPaths(dir).profile, 'utf8'), /我的事/)
  } finally {
    cleanup()
  }
})

test('fold 的 applyEvent 不认识的事件返回 false', () => {
  const state = emptyState()
  assert.equal(applyEvent(state, { kind: 'wat', at: '2026-11-01T10:00:00+08:00' }), false)
  assert.equal(applyEvent(state, null), false)
})

test('称呼以配置为准：seed 注入与 PROFILE 用 userName，空时回退到 seed 里的称呼', () => {
  const born = seedInjection()
  assert.match(born, /这是第一次和老大相处/)
  assert.match(seedInjection({ userName: '阿明' }), /这是第一次和阿明相处/)

  const { state } = fold([
    makeEvent('seed', 'dev-a', { name: '大肥鱼' }, at('2026-11-01T10:00:00+08:00')),
  ])
  const profile = renderProfile(state, at('2026-11-01T11:00:00+08:00').getTime(), { userName: '阿明' })
  assert.match(profile, /## 关于阿明/)
  assert.doesNotMatch(profile, /## 关于老大/)

  const seed = fold([
    makeEvent('seed', 'dev-a', { name: '大肥鱼', userCall: '老板' }, at('2026-11-01T10:00:00+08:00')),
  ])
  assert.match(
    renderProfile(seed.state, at('2026-11-01T11:00:00+08:00').getTime(), { userName: '阿明' }),
    /## 关于阿明/,
    '配置文件里的称呼优先于 seed 记下的',
  )
  assert.match(
    renderProfile(seed.state, at('2026-11-01T11:00:00+08:00').getTime(), { userName: '' }),
    /## 关于老板/,
    '没有配置时回退到 seed 记下的称呼',
  )

  assert.equal(userCall(seed.state, '阿明'), '阿明', '配置里的称呼优先于 seed 时记下的')
  assert.equal(userCall(seed.state, ''), '老板')
  assert.equal(personaName(seed.state, '阿鱼'), '阿鱼')
  assert.equal(personaName(seed.state, ''), '大肥鱼')
  assert.match(
    renderUserModel(seed.state, at('2026-11-01T11:00:00+08:00').getTime(), { userName: '阿明', name: '大肥鱼' }),
    /> 大肥鱼从对话里攒下的观察，可以单独拿走。/,
    'USER.md 的说明用配置里的名字，不写死「格」',
  )
  const injected = buildInjection(seed.state, at('2026-11-01T11:00:00+08:00').getTime(), { userName: '阿明', name: '阿鱼' })
  assert.match(injected, /【格·记忆】你叫阿鱼。你称呼对方为「阿明」。/)
})

test('reset all 把观察一起清掉，回到出生前', () => {
  const { state } = fold([
    makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00')),
    makeEvent(
      'observation',
      'dev-a',
      { key: '作息', value: '常熬夜', evidence: '又两点睡', confidence: 0.7 },
      at('2026-11-01T10:01:00+08:00'),
    ),
    makeEvent('reset', 'dev-a', { scope: 'all' }, at('2026-11-01T10:02:00+08:00')),
  ])
  assert.deepEqual(Object.keys(state.observations), [])
  assert.equal(state.phase, 'seed')
})

test('prompt: 超预算先丢提醒和情节，底线两条永远保住', () => {
  const { state } = fold([makeEvent('seed', 'dev-a', { name: '阿鱼' }, at('2026-11-01T10:00:00+08:00'))])
  const options = {
    memory: '- [a/b] 一条记忆',
    recall: '你以前说过：测试要跑完',
    episode: '【上次】「情节层怎么切段」（2 天前）',
    nudge: '要不要记一条？',
    loop: '上次有件事没接上：「xxx」',
    reminder: '记忆整理：标签「a」有 3 条旧记忆',
    rememberRule: false,
  }
  const full = buildInjection(state, Date.now(), options)
  assert.ok(full.includes('【上次】'))
  assert.ok(full.includes('记忆整理'))

  const tight = buildInjection(state, Date.now(), { ...options, maxChars: 310 })
  assert.ok(tight.length <= 310)
  assert.ok(!tight.includes('记忆整理'))
  assert.ok(tight.includes('【上次】'))
  assert.ok(tight.includes('不确定就说不确定'))
  assert.ok(tight.includes('你叫阿鱼'))

  const squeezy = buildInjection(state, Date.now(), { ...options, maxChars: 200 })
  assert.ok(squeezy.length <= 200)
  assert.ok(!squeezy.includes('【上次】'))
  assert.ok(squeezy.includes('不确定就说不确定'))
})
