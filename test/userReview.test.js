import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { dayKey } from '../src/distill.js'
import {
  autoReviewGate,
  buildUserReviewPrompt,
  findEvidenceMessage,
  nextReviewCounter,
  parseUserReview,
  selectReviewWindow,
  userReviewConfig,
} from '../src/userReview.js'
import { createUserReview } from '../src/wire/userReview.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('userReview: 窗口只取最近的可读 user/assistant 消息', () => {
  const events = [
    { kind: 'message', role: 'user', text: '第一条', at: '2026-12-19T10:00:00.000Z', id: 'a' },
    { kind: 'message', role: 'assistant', text: '好的', at: '2026-12-19T10:00:01.000Z', id: 'b' },
    { kind: 'message', role: 'user', text: '[已过滤：含密钥或隐私信息]', at: '2026-12-19T10:00:02.000Z', id: 'c' },
    { kind: 'affect', role: 'user', text: '不是消息', at: '2026-12-19T10:00:03.000Z', id: 'd' },
    { kind: 'message', role: 'user', text: '我晚上写代码', at: '2026-12-19T10:00:04.000Z', id: 'e' },
    { kind: 'message', role: 'assistant', text: '收到', at: '2026-12-19T10:00:05.000Z', id: 'f' },
    { kind: 'message', role: 'system', text: '系统提示', at: '2026-12-19T10:00:06.000Z', id: 'g' },
    { kind: 'message', role: 'user', text: '周末喜欢爬山', at: '2026-12-19T10:00:07.000Z', id: 'h' },
  ]
  const window = selectReviewWindow(events, { recentMessages: 4 })
  assert.deepEqual(window.map((item) => item.text), ['好的', '我晚上写代码', '收到', '周末喜欢爬山'])
  assert.deepEqual(window.map((item) => item.role), ['assistant', 'user', 'assistant', 'user'])

  // 空白差异不算差异；助手转述不算用户原话
  assert.equal(findEvidenceMessage('晚上写 代码', window)?.id, 'e')
  assert.equal(findEvidenceMessage('我晚上写代码', [{ role: 'assistant', text: '我晚上写代码' }]), null)
  assert.equal(findEvidenceMessage('', window), null)
})

test('userReview: prompt 带已有观察、最近对话与严格 JSON 要求', () => {
  const state = {
    observations: {
      作息: { key: '作息', value: '晚上写代码', confidence: 0.45 },
    },
  }
  const events = [
    { kind: 'message', role: 'user', text: '我晚上写代码，周末喜欢爬山', at: '2026-12-19T10:00:00.000Z', id: 'a' },
  ]
  const prompt = buildUserReviewPrompt({ state, events, nowMs: new Date('2026-12-19T10:00:00.000Z').getTime() })
  assert.ok(prompt)
  assert.match(prompt.user, /作息：晚上写代码（置信度 45%）/)
  assert.match(prompt.user, /用户：我晚上写代码，周末喜欢爬山/)
  assert.match(prompt.system, /只输出一个 JSON 对象/)
  assert.match(prompt.system, /"observations"/)
  assert.match(prompt.system, /最多提 3 条/)
  assert.match(prompt.system, /逐字出现/)
  assert.equal(buildUserReviewPrompt({ state, events: [{ kind: 'message', role: 'assistant', text: '收到' }] }), null)
})

test('userReview: 原话只认用户消息；首次是 0.45，手动来源写 manual-review', () => {
  const window = [{ role: 'user', text: '我其实每天 晚上都写代码，不太喜欢早上开会' }]
  const raw = '```json\n{"observations":[{"key":" 作息 ","value":"晚上写代码","evidence":"每天 晚上都写代码"}]}\n```'
  const parsed = parseUserReview(raw, { window })
  assert.equal(parsed.skipped.length, 0)
  assert.equal(parsed.writes.length, 1)
  assert.deepEqual(parsed.writes[0], {
    key: '作息',
    value: '晚上写代码',
    evidence: '每天 晚上都写代码',
    confidence: 0.45,
    why: 'auto-review',
  })
  const manual = parseUserReview(raw, { window, source: 'manual' })
  assert.equal(manual.writes[0].why, 'manual-review')
})

test('userReview: 编造原话、助手转述、敏感证据和重复 key 都会被丢', () => {
  const window = [
    { role: 'user', text: '我平时晚上写代码，不太喜欢早上开会' },
    { role: 'assistant', text: '看起来你喜欢早上开会' },
    { role: 'user', text: '我的 password: abc123' },
  ]
  const raw = JSON.stringify({
    observations: [
      { key: '作息', value: '晚上写代码', evidence: '每天早上开会' },
      { key: '口味', value: '喜欢早上开会', evidence: '看起来你喜欢早上开会' },
      { key: '安全', value: '密码 abc123', evidence: 'password: abc123' },
      { key: '作息', value: '晚上写代码', evidence: '平时晚上写代码' },
      { key: '作息', value: '晚上写代码', evidence: '平时晚上写代码' },
    ],
  })
  const parsed = parseUserReview(raw, { window })
  assert.equal(parsed.writes.length, 1)
  assert.equal(parsed.writes[0].key, '作息')
  assert.deepEqual(parsed.skipped.map((item) => item.reason), [
    'evidence-not-found',
    'evidence-not-found',
    'sensitive',
    'duplicate',
  ])
})

test('userReview: 不同原话再次支持才升级；已确定/same-evidence/超出上限跳过', () => {
  const state = {
    observations: {
      作息: { key: '作息', value: '晚睡', confidence: 0.45, evidence: '我一般晚上写代码' },
      回复长度: { key: '回复长度', value: '别太长', confidence: 0.6, evidence: '别写太长' },
    },
  }
  const window = [
    { role: 'user', text: '昨晚又熬到两点，今天好困' },
    { role: 'user', text: '现在住在杭州' },
    { role: 'user', text: '周末喜欢爬山' },
    { role: 'user', text: '回复别写太长' },
  ]
  const parsed = parseUserReview(JSON.stringify({
    observations: [
      { key: '作息', value: '常熬夜到两点', evidence: '昨晚又熬到两点' },
      { key: '回复长度', value: '别太长', evidence: '回复别写太长' },
      { key: '作息', value: '常熬夜到两点', evidence: '昨晚又熬到两点' },
      { key: '居住地', value: '住在杭州', evidence: '现在住在杭州' },
      { key: '爱好', value: '周末喜欢爬山', evidence: '周末喜欢爬山' },
      { key: '心情', value: '今天好困', evidence: '今天好困' },
    ],
  }), { window, state })
  assert.deepEqual(parsed.writes.map((item) => [item.key, item.confidence, Boolean(item.promoted)]), [
    ['作息', 0.7, true],
    ['居住地', 0.45, false],
    ['爱好', 0.45, false],
  ])
  assert.deepEqual(parsed.skipped.map((item) => item.reason), ['already-confident', 'duplicate', 'limit'])

  const same = parseUserReview(JSON.stringify({
    observations: [{ key: '作息', value: '晚睡', evidence: '我一般晚上写代码' }],
  }), {
    window: [{ role: 'user', text: '我一般晚上写代码' }],
    state,
  })
  assert.equal(same.writes.length, 0)
  assert.deepEqual(same.skipped.map((item) => item.reason), ['same-evidence'])

  const invalid = parseUserReview('不是 JSON', { window, state })
  assert.equal(invalid.writes.length, 0)
  assert.equal(invalid.skipped[0].reason, 'invalid-json')
})

test('userReview: 自动门槛看开关、每日上限和是否有新用户回合', () => {
  const nowMs = new Date(2026, 11, 19, 12, 0, 0).getTime()
  const today = dayKey(nowMs)
  const options = { enabled: true, everyTurns: 20, idleMinutes: 10, maxPerDay: 2 }
  assert.deepEqual(
    autoReviewGate({ day: today, count: 0, lastTurn: 10 }, { userTurns: 11, nowMs, options }),
    { ok: true, count: 0, sinceTurns: 1 },
  )
  assert.equal(autoReviewGate({ day: today, count: 0, lastTurn: 10 }, { userTurns: 11, nowMs, options: { ...options, enabled: false } }).reason, 'disabled')
  assert.equal(autoReviewGate({ day: today, count: 2, lastTurn: 10 }, { userTurns: 11, nowMs, options }).reason, 'daily-limit')
  assert.equal(autoReviewGate({ day: today, count: 0, lastTurn: 10 }, { userTurns: 10, nowMs, options }).reason, 'no-new-dialogue')
  assert.equal(autoReviewGate({}, { userTurns: 11, nowMs, options }).reason, 'uninitialized')
  assert.deepEqual(autoReviewGate({ day: '2026-12-18', count: 2, lastTurn: 10 }, { userTurns: 11, nowMs, options }), { ok: true, count: 0, sinceTurns: 1 })

  assert.deepEqual(
    nextReviewCounter({ day: today, count: 1, lastTurn: 10 }, { userTurns: 12, nowMs }),
    { day: today, count: 2, lastTurn: 12, at: new Date(nowMs).toISOString() },
  )
  assert.deepEqual(
    nextReviewCounter({ day: '2026-12-18', count: 2, lastTurn: 10 }, { userTurns: 12, nowMs }),
    { day: today, count: 1, lastTurn: 12, at: new Date(nowMs).toISOString() },
  )

  const tuned = userReviewConfig({ everyTurns: -5, idleMinutes: 99999, maxPerRun: 100 })
  assert.equal(tuned.everyTurns, 0)
  assert.equal(tuned.idleMinutes, 1440)
  assert.equal(tuned.maxPerRun, 10)
})

test('userReview: 手动整理写 observation 并计数，第二次不同原话升级旧观察', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-review-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const outputs = [
    JSON.stringify({ observations: [{ key: '作息', value: '晚上写代码', evidence: '每天晚上都写代码' }] }),
    JSON.stringify({
      observations: [
        { key: '作息', value: '晚上写代码', evidence: '平时晚上也写代码' },
        { key: '口味', value: '周末喜欢爬山', evidence: '周末喜欢爬山' },
      ],
    }),
  ]
  const prompts = []
  let calls = 0
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      if (key === 'llm') {
        return {
          stream: (options) => {
            prompts.push(options)
            const text = outputs[calls]
            calls += 1
            return (async function* () {
              yield { type: 'text-delta', text }
            })()
          },
        }
      }
      return undefined
    },
  }

  let state = { observations: {}, stats: { userTurns: 1 } }
  let events = [
    { kind: 'message', role: 'user', text: '我每天晚上都写代码，不太喜欢早上开会', at: '2026-12-19T10:00:00.000Z', id: 'm1' },
  ]
  const recorded = []
  const review = createUserReview(ctx, {
    cfg: { userReview: {} },
    dataDir: dir,
    refresh: () => ({ state, scan: { events } }),
    record: (draft) => {
      recorded.push(draft)
      state = {
        ...state,
        observations: {
          ...state.observations,
          [draft.key]: { ...draft, key: draft.key, updatedAt: new Date().toISOString() },
        },
      }
      events = [...events, { ...draft, id: `e${recorded.length}`, at: new Date().toISOString() }]
    },
    log: { info() {}, warn() {} },
  })
  t.after(() => review.dispose())

  const first = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(first.ok, true)
  assert.equal(first.added, 1)
  assert.equal(first.promoted, 0)
  assert.equal(recorded.length, 1)
  assert.deepEqual(recorded[0], {
    kind: 'observation',
    key: '作息',
    value: '晚上写代码',
    evidence: '每天晚上都写代码',
    confidence: 0.45,
    why: 'manual-review',
  })
  const counterFile = join(dir, 'runtime', 'user-review.json')
  let counter = JSON.parse(readFileSync(counterFile, 'utf8'))
  assert.equal(counter.count, 1)
  assert.equal(counter.lastTurn, 1)
  assert.equal(counter.day, dayKey(Date.now()))
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].purpose, /personality-user-review/)
  assert.equal(prompts[0].provider, 'fake')

  state = { ...state, stats: { userTurns: 2 } }
  events = [...events, {
    kind: 'message', role: 'user', text: '我周末喜欢爬山，平时晚上也写代码', at: '2026-12-19T10:01:00.000Z', id: 'm2',
  }]
  const second = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(second.ok, true)
  assert.equal(second.added, 1)
  assert.equal(second.promoted, 1)
  assert.equal(recorded.length, 3)
  const promoted = recorded.filter((item) => item.key === '作息').at(-1)
  const added = recorded.find((item) => item.key === '口味')
  assert.equal(promoted.confidence, 0.7)
  assert.equal(promoted.why, 'manual-review')
  assert.equal(added.confidence, 0.45)
  assert.equal(added.why, 'manual-review')
  counter = JSON.parse(readFileSync(counterFile, 'utf8'))
  assert.equal(counter.count, 2)
  assert.equal(counter.lastTurn, 2)
})

test('userReview: 自动整理按回合触发，重启不重复旧对话，每日上限生效', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-review-auto-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  let calls = 0
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      if (key === 'llm') {
        return {
          stream: () => {
            calls += 1
            return (async function* () {
              yield { type: 'text-delta', text: JSON.stringify({ observations: [{ key: '作息', value: '晚上写代码', evidence: '我晚上写代码' }] }) }
            })()
          },
        }
      }
      return undefined
    },
  }

  let state = { observations: {}, stats: { userTurns: 5 } }
  let events = [{ kind: 'message', role: 'user', text: '我晚上写代码', at: '2026-12-19T10:00:00.000Z', id: 'm1' }]
  const recorded = []
  const review = createUserReview(ctx, {
    cfg: { userReview: { enabled: true, everyTurns: 1, idleMinutes: 0, maxPerDay: 1 } },
    dataDir: dir,
    refresh: () => ({ state, scan: { events } }),
    record: (draft) => {
      recorded.push(draft)
      state = { ...state, observations: { ...state.observations, [draft.key]: { ...draft, updatedAt: new Date().toISOString() } } }
    },
    log: { info() {}, warn() {} },
  })
  t.after(() => review.dispose())

  // 第一次没有任何计数文件：先记下当前回合数作为游标，不翻旧账
  review.onTurnEnd()
  await wait(20)
  assert.equal(calls, 0)
  assert.equal(recorded.length, 0)

  // 新的用户回合到门槛，自动跑一次
  state = { ...state, stats: { userTurns: 6 } }
  events = [...events, { kind: 'message', role: 'user', text: '我晚上写代码，周末回爬山', at: '2026-12-19T10:01:00.000Z', id: 'm2' }]
  review.onTurnEnd()
  await wait(50)
  assert.equal(calls, 1)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].why, 'auto-review')
  assert.equal(recorded[0].confidence, 0.45)
  const counter = JSON.parse(readFileSync(join(dir, 'runtime', 'user-review.json'), 'utf8'))
  assert.equal(counter.count, 1)
  assert.equal(counter.lastTurn, 6)

  // 同一天已到每日上限：再有新回合也不自动跑
  state = { ...state, stats: { userTurns: 7 } }
  events = [...events, { kind: 'message', role: 'user', text: '我还是晚上写代码', at: '2026-12-19T10:02:00.000Z', id: 'm3' }]
  review.onTurnEnd()
  await wait(30)
  assert.equal(calls, 1)

  // 手动整理不受每日上限限制，仍可跑；成功后把游标推到当前回合
  const manual = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(manual.ok, true)
  assert.equal(calls, 2)
  const after = JSON.parse(readFileSync(join(dir, 'runtime', 'user-review.json'), 'utf8'))
  assert.equal(after.count, 2)
  assert.equal(after.lastTurn, 7)
})

test('userReview: 模型失败不写观察也不写计数', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-review-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      if (key === 'llm') {
        return {
          stream: () => (async function* () {
            throw new Error('boom')
          })(),
        }
      }
      return undefined
    },
  }
  const recorded = []
  const review = createUserReview(ctx, {
    cfg: { userReview: {} },
    dataDir: dir,
    refresh: () => ({
      state: { observations: {}, stats: { userTurns: 1 } },
      scan: { events: [{ kind: 'message', role: 'user', text: '我晚上写代码', at: '2026-12-19T10:00:00.000Z', id: 'm1' }] },
    }),
    record: (draft) => recorded.push(draft),
    log: { info() {}, warn() {} },
  })
  t.after(() => review.dispose())
  const result = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'model-error')
  assert.equal(recorded.length, 0)
  assert.equal(existsSync(join(dir, 'runtime', 'user-review.json')), false)
})

test('userReview: 整理时自动去重并清掉过期的低置信度观察，较确定的不动', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-review-prune-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      if (key === 'llm') {
        return {
          stream: () => (async function* () {
            yield { type: 'text-delta', text: JSON.stringify({ observations: [] }) }
          })(),
        }
      }
      return undefined
    },
  }
  const oldAt = '2026-10-01T10:00:00.000Z'
  let state = {
    stats: { userTurns: 3 },
    observations: {
      界面组织原则: {
        key: '界面组织原则', value: '认为概览页只应放只读内容，可修改的文件和卡片要放回各自所属的页签',
        evidence: '原话证据一', confidence: 0.45, updatedAt: '2026-12-20T10:00:00.000Z',
      },
      界面结构偏好: {
        key: '界面结构偏好', value: '认为可修改的卡片不该放在概览页，概览只应放只读内容，能改的应回到所属页签',
        evidence: '原话证据二', confidence: 0.45, count: 2, updatedAt: '2026-12-20T10:00:00.000Z',
      },
      陈旧猜测: {
        key: '陈旧猜测', value: '喜欢早上开会', evidence: '原话证据三', confidence: 0.45, updatedAt: oldAt,
      },
      陈旧事实: {
        key: '陈旧事实', value: '日常使用深色主题', evidence: '原话证据四', confidence: 0.8, updatedAt: oldAt,
      },
    },
  }
  const events = [{ kind: 'message', role: 'user', text: '我平时晚上写代码', at: '2026-12-29T10:00:00.000Z', id: 'm1' }]
  const recorded = []
  const review = createUserReview(ctx, {
    cfg: { userReview: { pruneEnabled: true, pruneStaleDays: 60 } },
    dataDir: dir,
    refresh: () => ({ state, scan: { events } }),
    record: (draft) => {
      recorded.push(draft)
      if (draft.kind === 'observation-drop') {
        const rest = { ...state.observations }
        delete rest[draft.key]
        state = { ...state, observations: rest }
      }
    },
    log: { info() {}, warn() {} },
  })
  t.after(() => review.dispose())

  const result = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(result.ok, true)
  assert.equal(result.pruned, 2)
  assert.deepEqual(recorded.map((draft) => [draft.kind, draft.key]), [
    ['observation-drop', '界面组织原则'],
    ['observation-drop', '陈旧猜测'],
  ])
  assert.match(recorded[0].why, /自动去重：与「界面结构偏好」重复/)
  assert.match(recorded[1].why, /自动清理：60 天/)
  assert.ok(state.observations.界面结构偏好, '重复组里保留更可信/更完整的一条')
  assert.ok(state.observations.陈旧事实, '较确定的观察不自动删')
  assert.match(result.message, /清理 2 条/)
})
