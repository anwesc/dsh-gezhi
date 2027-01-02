import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeEvent } from '../src/journal.js'
import { applyEvent, fold } from '../src/replay.js'
import {
  buildGrowthReviewPrompt,
  growthReadiness,
  growthReviewConfig,
  growthTodayTotal,
  growthTodayTotals,
  parseGrowthReview,
  recentGrowthEvidence,
  selectGrowthWindow,
  usedGrowthEvidence,
} from '../src/growth.js'
import { createGrowthReview } from '../src/wire/growthReview.js'
import { completeWithMeta, pickModel } from '../src/wire/consolidate.js'
import { registerPersonaTools } from '../src/tools.js'
import { defineTool } from '../src/define-tool.js'

const T0 = new Date('2026-11-01T10:00:00+08:00')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 出生满 24 小时、聊过 25 轮的状态：成长门槛都通过。 */
function agedState() {
  const events = [makeEvent('seed', 'dev-a', { name: '阿鱼' }, T0)]
  for (let i = 0; i < 25; i += 1) {
    events.push(makeEvent('affect', 'dev-a', {
      signal: { v: 0.5, e: 0.3, t: 0 },
      role: 'user',
      why: ['chat'],
    }, new Date(T0.getTime() + (i + 1) * 3600_000)))
  }
  return fold(events).state
}

test('growth: prompt 带当前六轴与最近对话，要求严格 JSON 与原话证据', () => {
  const state = agedState()
  const events = [
    { kind: 'message', role: 'user', text: '你就直接说，别绕弯子', at: '2026-11-02T10:00:00.000Z', id: 'm1' },
    { kind: 'message', role: 'assistant', text: '好，我直接说。', at: '2026-11-02T10:00:01.000Z', id: 'm2' },
    { kind: 'growth', axis: 'warmth', delta: 0.02, evidence: [{ quote: '之前用过的那句话' }], at: '2026-11-02T09:00:00.000Z' },
  ]
  const prompt = buildGrowthReviewPrompt({ state, events, nowMs: new Date('2026-11-02T10:00:05.000Z').getTime() })
  assert.ok(prompt)
  assert.match(prompt.user, /直接\(directness\) 当前 0\.50，已长过 0 次，今日已动 0\.00/)
  assert.match(prompt.user, /温度\(warmth\) 当前 0\.50，已长过 0 次，今日已动 0\.02/)
  assert.match(prompt.user, /用户：你就直接说，别绕弯子/)
  assert.match(prompt.user, /最近 7 天的用户消息/)
  assert.match(prompt.user, /最多 60 条/)
  assert.match(prompt.user, /【已经用过的原话】[\s\S]*之前用过的那句话/)
  assert.match(prompt.system, /只输出一个 JSON 对象/)
  assert.match(prompt.system, /"growth"/)
  assert.match(prompt.system, /逐字出现/)
  assert.match(prompt.system, /逐根检查这六根轴/)
  assert.match(prompt.system, /每根轴最多提 1 条、一次最多提 6 条/)
  assert.match(prompt.system, /之前用过的原话不能再作为证据/)
  assert.equal(buildGrowthReviewPrompt({ state, events: [{ kind: 'message', role: 'assistant', text: '收到' }] }), null)
})

test('growth: 证据窗口取最近 7 天的用户消息，最多 60 条并均匀抽样', () => {
  const now = new Date('2026-11-10T12:00:00.000Z').getTime()
  const day = 86400000
  const events = [
    { kind: 'message', role: 'user', text: '太旧了', at: new Date(now - 8 * day).toISOString(), id: 'old' },
    { kind: 'message', role: 'assistant', text: '助手的话', at: new Date(now - day).toISOString(), id: 'a' },
  ]
  for (let i = 0; i < 100; i += 1) {
    events.push({
      kind: 'message', role: 'user', text: `消息${i}`,
      at: new Date(now - (100 - i) * 60000).toISOString(), id: `u${i}`,
    })
  }
  const all = selectGrowthWindow(events, { nowMs: now, options: { recentMessages: 200, maxAgeDays: 7 } })
  assert.equal(all.length, 100)
  assert.ok(!all.some((message) => message.id === 'old'), '超过 7 天的不进窗口')
  assert.ok(!all.some((message) => message.id === 'a'), '助手消息不当证据')

  const sampled = selectGrowthWindow(events, { nowMs: now, options: { recentMessages: 10, maxAgeDays: 7 } })
  assert.equal(sampled.length, 10)
  assert.equal(sampled[0].text, '消息0', '保留最早的样本')
  assert.equal(sampled.at(-1).text, '消息99', '保留最近的样本')
  assert.ok(sampled.every((message) => message.role === 'user'))
})

test('growth: 原话可逐字核验，写入后重放按阻力生效', () => {
  const state = agedState()
  const window = [{ role: 'user', text: '你就直接说，别绕弯子', id: 'm1', session: 's1' }]
  const raw = JSON.stringify({
    growth: [{ axis: 'directness', delta: 0.02, evidence: '别绕弯子', gist: '喜欢直说' }],
  })
  const parsed = parseGrowthReview(raw, { window, state, nowMs: T0.getTime() })
  assert.equal(parsed.skipped.length, 0)
  assert.equal(parsed.writes.length, 1)
  assert.equal(parsed.writes[0].axis, 'directness')
  assert.equal(parsed.writes[0].delta, 0.02)
  assert.equal(parsed.writes[0].evidence, '别绕弯子')
  assert.deepEqual(parsed.writes[0].evidenceRefs, [
    { sessionId: 's1', messageId: 'm1', quote: '别绕弯子' },
  ])
  assert.ok(Math.abs(parsed.writes[0].estimated - 0.02) < 1e-9)

  const next = structuredClone(state)
  applyEvent(next, makeEvent('growth', 'dev-a', {
    axis: parsed.writes[0].axis,
    delta: parsed.writes[0].delta,
    evidence: parsed.writes[0].evidenceRefs,
    gist: parsed.writes[0].gist,
  }, new Date(T0.getTime() + 26 * 3600_000)))
  assert.ok(Math.abs(next.traits.directness.v - 0.52) < 1e-9)
  assert.equal(next.traits.directness.n, 1)
})

test('growth: 模型直接给数组或单个对象也能解析；非 JSON 标 invalid-json', () => {
  const state = agedState()
  const window = [{ role: 'user', text: '你就直接说，别绕弯子', id: 'm1', session: 's1' }]
  const fromArray = parseGrowthReview(
    JSON.stringify([{ axis: 'directness', delta: 0.02, evidence: '别绕弯子', gist: '喜欢直说' }]),
    { window, state, nowMs: T0.getTime() },
  )
  assert.equal(fromArray.writes.length, 1)
  const fromObject = parseGrowthReview(
    JSON.stringify({ growth: { axis: 'warmth', delta: 0.02, evidence: '别绕弯子', gist: '更温和' } }),
    { window, state, nowMs: T0.getTime() },
  )
  assert.equal(fromObject.writes.length, 1)
  const bad = parseGrowthReview('不是 JSON', { window, state, nowMs: T0.getTime() })
  assert.deepEqual(bad.writes, [])
  assert.deepEqual(bad.skipped, [{ reason: 'invalid-json' }])
})

test('growth: 编造原话/助手转述/过大步长/敏感内容/重复证据都会被丢', () => {
  const state = agedState()
  const window = [
    { role: 'user', text: '你就直接说，别绕弯子；我的 password: abc123', id: 'm1' },
    { role: 'assistant', text: '看起来你喜欢直说', id: 'm2' },
  ]
  const raw = JSON.stringify({
    growth: [
      { axis: 'warmth', delta: 0.02, evidence: '你从来没有说过这句', gist: '编的' },
      { axis: 'liveliness', delta: 0.02, evidence: '看起来你喜欢直说', gist: '助手转述' },
      { axis: 'rigor', delta: 0.05, evidence: '别绕弯子', gist: '步子太大' },
      { axis: 'directness', delta: 0, evidence: '别绕弯子', gist: '零变化' },
      { axis: 'nope', delta: 0.02, evidence: '别绕弯子' },
      { axis: 'warmth', delta: 0.02, evidence: 'password: abc123', gist: '敏感' },
    ],
  })
  const parsed = parseGrowthReview(raw, { window, state, nowMs: T0.getTime() })
  assert.equal(parsed.writes.length, 0)
  assert.deepEqual(parsed.skipped.map((item) => item.reason), [
    'evidence-not-found',
    'evidence-not-found',
    'bad-delta',
    'bad-delta',
    'unknown-axis',
    'sensitive',
  ])
  const reused = parseGrowthReview(
    JSON.stringify({ growth: [{ axis: 'directness', delta: 0.02, evidence: '别绕弯子', gist: '换一句' }] }),
    { window, state, nowMs: T0.getTime(), usedEvidence: new Set(['别绕弯子']) },
  )
  assert.deepEqual(reused.skipped.map((item) => item.reason), ['evidence-reused'])
})

test('growth: pinned、每日上限、未满门槛都挡住', () => {
  const state = agedState()
  state.traits.rigor.pinned = true
  const window = [{ role: 'user', text: '你就直接说，别绕弯子；回复别写太长', id: 'm1' }]
  const raw = JSON.stringify({
    growth: [
      { axis: 'rigor', delta: 0.02, evidence: '别绕弯子', gist: '锁了' },
      { axis: 'directness', delta: 0.02, evidence: '回复别写太长', gist: '今天到头了' },
    ],
  })
  const capped = parseGrowthReview(raw, {
    window, state, nowMs: T0.getTime(), todayTotal: { directness: 0.05 },
    options: { maxPerRun: 2 },
  })
  assert.equal(capped.writes.length, 0)
  assert.deepEqual(capped.skipped.map((item) => item.reason), ['pinned', 'daily-cap'])

  const young = fold([makeEvent('seed', 'dev-a', { name: '阿鱼' }, T0)]).state
  const parsed = parseGrowthReview(
    JSON.stringify({ growth: [{ axis: 'warmth', delta: 0.02, evidence: '别绕弯子', gist: '太早' }] }),
    { window, state: young, nowMs: T0.getTime() },
  )
  assert.deepEqual(parsed.skipped.map((item) => item.reason), ['too-early'])

  const limited = parseGrowthReview(JSON.stringify({
    growth: [
      { axis: 'warmth', delta: 0.02, evidence: '别绕弯子', gist: '第一条' },
      { axis: 'directness', delta: 0.02, evidence: '回复别写太长', gist: '第二条' },
    ],
  }), { window, state, nowMs: T0.getTime(), options: { maxPerRun: 1 } })
  assert.equal(limited.writes.length, 1)
  assert.deepEqual(limited.skipped.map((item) => item.reason), ['limit'])
})

test('growth: 默认一次可推动多根轴，同一根轴只收第一条', () => {
  const state = agedState()
  const window = [
    { role: 'user', text: '你就直接说，别绕弯子', id: 'm1', session: 's1' },
    { role: 'user', text: '回复别写太长', id: 'm2', session: 's1' },
  ]
  const parsed = parseGrowthReview(JSON.stringify({
    growth: [
      { axis: 'directness', delta: 0.02, evidence: '别绕弯子', gist: '喜欢直说' },
      { axis: 'directness', delta: 0.02, evidence: '回复别写太长', gist: '同一根轴第二条' },
      { axis: 'warmth', delta: 0.03, evidence: '回复别写太长', gist: '更温和' },
    ],
  }), { window, state, nowMs: T0.getTime() })
  assert.deepEqual(parsed.writes.map((write) => write.axis), ['directness', 'warmth'])
  assert.deepEqual(parsed.skipped, [{ reason: 'duplicate-axis', axis: 'directness' }])
  assert.ok(Math.abs(parsed.writes[1].estimated - 0.03) < 1e-9)
})

test('growth: 今日累计与已用证据能从事件里算出来，配置越界值回落默认', () => {
  const today = '2026-11-02T10:00:00+08:00'
  const events = [
    { kind: 'growth', axis: 'warmth', delta: 0.02, evidence: [{ quote: '别绕弯子' }], at: today },
    { kind: 'growth', axis: 'warmth', delta: -0.02, evidence: [{ quote: '回复别写太长' }], at: today },
    { kind: 'growth', axis: 'rigor', delta: 0.03, evidence: '别绕弯子', at: '2026-11-01T10:00:00+08:00' },
    { kind: 'shift', axis: 'warmth', delta: 0.05, at: today },
  ]
  const now = new Date(today).getTime()
  assert.ok(Math.abs(growthTodayTotal(events, 'warmth', now) - 0.04) < 1e-9)
  assert.equal(growthTodayTotal(events, 'rigor', now), 0)
  assert.equal(Math.round(growthTodayTotals(events, now).warmth * 100) / 100, 0.04)
  assert.deepEqual([...usedGrowthEvidence(events)].sort(), ['回复别写太长', '别绕弯子'].sort())
  const recent = recentGrowthEvidence([
    { kind: 'growth', axis: 'warmth', delta: 0.02, evidence: [{ quote: '旧的' }], at: '2026-11-01T09:00:00+08:00' },
    { kind: 'growth', axis: 'rigor', delta: 0.02, evidence: '新的', at: '2026-11-02T09:00:00+08:00' },
    { kind: 'shift', axis: 'rigor', delta: 0.05, evidence: '不是成长', at: '2026-11-03T09:00:00+08:00' },
  ], 1)
  assert.deepEqual(recent.map((item) => item.quote), ['新的'])
  assert.equal(growthTodayTotal([{ kind: 'growth', axis: 'warmth', delta: '坏数据' }], 'warmth', now), 0)

  const cfg = growthReviewConfig({ everyTurns: -5, idleMinutes: 99999, maxPerRun: 100, maxPerDay: 0, messageMaxChars: 1 })
  assert.equal(cfg.everyTurns, 0)
  assert.equal(cfg.idleMinutes, 1440)
  assert.equal(cfg.maxPerRun, 6)
  assert.equal(cfg.maxPerDay, 0)
  assert.equal(cfg.messageMaxChars, 100)
})

test('growth: 后台整理写入 growth 事件并计数，没有模型时安静跳过', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-growth-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  let state = agedState()
  const message = (id, text, at) => ({ kind: 'message', role: 'user', text, at, id, session: 's1' })
  let events = [
    message('m1', '你就直接说，别绕弯子', new Date().toISOString()),
  ]
  const recorded = []
  let calls = 0
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      if (key === 'llm') {
        return {
          stream: (options) => {
            calls += 1
            assert.match(options.purpose, /personality-growth/)
            return (async function* () {
              yield {
                type: 'text-delta',
                text: JSON.stringify({
                  growth: [{ axis: 'directness', delta: 0.02, evidence: '别绕弯子', gist: '喜欢直说' }],
                }),
              }
            })()
          },
        }
      }
      return undefined
    },
  }
  const review = createGrowthReview(ctx, {
    cfg: { growthReview: { enabled: true, everyTurns: 1, idleMinutes: 0, maxPerDay: 1 } },
    dataDir: dir,
    refresh: () => ({ state, scan: { events } }),
    record: (draft) => {
      recorded.push(draft)
      const event = { id: `g${recorded.length}`, at: new Date().toISOString(), ...draft }
      events = [...events, event]
      applyEvent(state, event)
    },
    log: { info() {}, warn() {} },
  })
  t.after(() => review.dispose())

  const result = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(result.ok, true)
  assert.equal(result.changed, 1)
  assert.equal(calls, 1)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].kind, 'growth')
  assert.equal(recorded[0].axis, 'directness')
  assert.equal(recorded[0].delta, 0.02)
  assert.equal(recorded[0].why, 'auto-review')
  assert.deepEqual(recorded[0].evidence, [{ sessionId: 's1', messageId: 'm1', quote: '别绕弯子' }])
  const counter = JSON.parse(readFileSync(join(dir, 'runtime', 'growth-review.json'), 'utf8'))
  assert.equal(counter.count, 1)
  assert.equal(counter.lastTurn, 25)
  assert.equal(counter.lastReview.changed, 1)
  assert.equal(counter.lastReview.windowMessages, 1)
  assert.deepEqual(counter.lastReview.axes, [{ axis: 'directness', delta: 0.02 }])
  assert.deepEqual(counter.lastReview.skipped, [])

  // 同一句原话不能再次推动；没有新证据时这次不再写
  const again = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(again.ok, true)
  assert.equal(again.changed, 0)
  assert.equal(recorded.length, 1)
  const afterAgain = JSON.parse(readFileSync(join(dir, 'runtime', 'growth-review.json'), 'utf8'))
  assert.equal(afterAgain.count, 1, '零写入的整理不占当天额度')
  assert.equal(afterAgain.lastTurn, 25)

  const noModel = createGrowthReview({ get: () => undefined }, {
    cfg: { growthReview: {} },
    dataDir: dir,
    refresh: () => ({ state, scan: { events } }),
    record: () => { throw new Error('没有模型不该写入') },
    log: { info() {}, warn() {} },
  })
  const skipped = await noModel.run({ manual: true, trigger: 'manual' })
  assert.equal(skipped.ok, false)
  assert.equal(skipped.code, 'no-model')
  noModel.dispose()
})

test('growth: 模型返回非法 JSON 时保留预览并说明原因，不谎报没证据', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-growth-badjson-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const state = agedState()
  const events = [{
    kind: 'message', role: 'user', text: '你就直接说，别绕弯子',
    at: new Date().toISOString(), id: 'm1', session: 's1',
  }]
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      if (key === 'llm') {
        return {
          stream: () => (async function* () {
            yield { type: 'text-delta', text: '这不是 JSON' }
          })(),
        }
      }
      return undefined
    },
  }
  const review = createGrowthReview(ctx, {
    cfg: { growthReview: {} },
    dataDir: dir,
    refresh: () => ({ state, scan: { events } }),
    record: () => { throw new Error('解析失败不该写事件') },
    log: { info() {}, warn() {} },
  })
  t.after(() => review.dispose())
  const result = await review.run({ manual: true, trigger: 'manual' })
  assert.equal(result.ok, true)
  assert.equal(result.changed, 0)
  assert.match(result.message, /invalid-json/)
  assert.equal(result.lastReview.rawChars, '这不是 JSON'.length)
  assert.equal(result.lastReview.rawPreview, '这不是 JSON')
  const counter = JSON.parse(readFileSync(join(dir, 'runtime', 'growth-review.json'), 'utf8'))
  assert.equal(counter.lastReview.rawPreview, '这不是 JSON')
})

test('llm 辅助：pickModel 透传推理强度，completeWithMeta 统计思考与正文', async () => {
  let captured = null
  const ctx = {
    get(key) {
      if (key === 'llm') {
        return {
          stream: (options) => {
            captured = options
            return (async function* () {
              yield { type: 'reasoning-delta', text: '想一想' }
              yield { type: 'text-delta', text: '{"growth":[]}' }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      }
      if (key === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'google', model: 'gemini-4-hydrogen', reasoningEffort: 'low' }) }
      }
      return undefined
    },
  }
  const target = pickModel(ctx)
  assert.equal(target.reasoningEffort, 'low')
  const meta = await completeWithMeta(target, { system: 's', user: 'u', maxTokens: 100, temperature: 0, purpose: 'test' })
  assert.equal(captured.reasoningEffort, 'low', '必须把选中的推理强度传给宿主模型')
  assert.deepEqual(meta, {
    text: '{"growth":[]}',
    reasoningChars: 3,
    finish: 'stop',
    chunkTypes: { 'reasoning-delta': 1, 'text-delta': 1, finish: 1 },
  })
})

test('llm 辅助：优先用会话正在用的模型；流以 error 结束时抛出真实原因', async () => {
  let captured = null
  const ctx = {
    get(key) {
      if (key === 'llm') {
        return {
          stream: (options) => {
            captured = options
            return (async function* () {
              yield {
                type: 'finish',
                reason: { kind: 'error', failure: { message: '模型不可用', code: 'MODEL_FAIL', status: 503 } },
              }
            })()
          },
        }
      }
      if (key === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'google', model: 'bad-default-model' }) }
      }
      return undefined
    },
  }
  const agent = {
    model: { current: () => ({ provider: 'yowoapic', model: 'deepseek-flash', reasoningEffort: 'low' }) },
  }
  const target = pickModel(ctx, agent)
  assert.equal(target.provider, 'yowoapic')
  assert.equal(target.model, 'deepseek-flash')
  assert.equal(target.reasoningEffort, 'low')
  await assert.rejects(
    () => completeWithMeta(target, { system: 's', user: 'u', maxTokens: 100, temperature: 0, purpose: 'test' }),
    /模型流结束于 error：模型不可用（MODEL_FAIL）/,
  )
  assert.equal(captured.model, 'deepseek-flash')
})

test('tools: persona_grow 核验证据与日上限，通过后写 growth 事件', async () => {
  let state = agedState()
  const recorded = []
  const tools = new Map()
  const ctx = { tools: { register: (definition) => { tools.set(definition.name, definition); return () => {} } } }
  registerPersonaTools(ctx, defineTool, {
    dataDir: 'D:/tmp-personality-growth-tool',
    deviceId: 'dev-a',
    refresh: () => ({ state }),
    record: (draft) => {
      recorded.push(draft)
      applyEvent(state, { id: 'g1', at: new Date().toISOString(), ...draft })
    },
    verifyEvidence: (quote) => quote.includes('别绕弯子'),
    growthToday: () => 0.05,
    getConfig: () => ({}),
    render: () => '',
    writeExport: () => '',
    writeUserModel: () => '',
    writeExportZip: () => '',
    userName: () => '老大',
  })
  const tool = tools.get('persona_grow')
  assert.ok(tool, '应当注册 persona_grow')
  assert.match(await tool.execute({ axis: 'directness', delta: 0.02, evidence: '你就直接说，别绕弯子' }), /没有执行.*daily-cap/)
  assert.match(await tool.execute({ axis: 'directness', delta: 0.02, evidence: '嗯' }), /至少 6 字/)
  assert.match(await tool.execute({ axis: 'directness', delta: 0.02, evidence: '你从没这么说过啊' }), /找不到原话/)
  assert.match(await tool.execute({ axis: 'directness', delta: 0.05, evidence: '你就直接说，别绕弯子' }), /delta-too-large/)
  assert.match(await tool.execute({ axis: 'directness', delta: 0.02, evidence: 'password: abc123' }), /敏感信息/)
  assert.equal(recorded.length, 0)
  const remember = tools.get('persona_remember')
  assert.match(await remember.execute({ title: '密钥', content: 'API_KEY=abc123' }), /敏感信息/)
  const observe = tools.get('persona_observe')
  assert.match(await observe.execute({ key: '密码', value: '记一下', evidence: 'password: abc123' }), /敏感信息/)
  assert.equal(recorded.length, 0)
})

test('tools: persona_growth_review 转发手动整理结果与跳过原因', async () => {
  const tools = new Map()
  const ctx = { tools: { register: (definition) => { tools.set(definition.name, definition); return () => {} } } }
  registerPersonaTools(ctx, defineTool, {
    dataDir: 'D:/tmp-personality-growth-review-tool',
    deviceId: 'dev-a',
    refresh: () => ({ state: agedState() }),
    record: () => ({}),
    getConfig: () => ({}),
    render: () => '',
    writeExport: () => '',
    writeUserModel: () => '',
    writeExportZip: () => '',
    userName: () => '老大',
    reviewGrowth: async () => ({
      ok: true,
      changed: 1,
      message: '性格整理完：directness +0.02。',
      lastReview: {
        windowMessages: 60,
        skipped: [{ reason: 'evidence-not-found', axis: 'warmth' }],
      },
    }),
  })
  const tool = tools.get('persona_growth_review')
  assert.ok(tool, '应当注册 persona_growth_review')
  const text = await tool.execute()
  assert.match(text, /directness \+0\.02/)
  assert.match(text, /跳过原因：evidence-not-found/)
  assert.match(text, /证据窗口：60 条用户消息/)
})

test('growth: 新默认和自动整理前的门槛、锁定、额度及新原话检查', () => {
  const options = growthReviewConfig({})
  assert.deepEqual([options.everyTurns, options.idleMinutes, options.maxPerDay, options.recentMessages, options.maxAgeDays, options.messageMaxChars], [40, 60, 1, 60, 7, 200])
  const state = agedState()
  const now = Date.now()
  const at = new Date(now).toISOString()
  const events = Array.from({ length: 5 }, (_, n) => ({ kind: 'message', role: 'user', text: `请保持严谨${n}`, at }))
  const ready = () => growthReadiness(state, events, { lastTurn: 20 }, options, now)
  assert.equal(ready().pending, 5)
  const history = Array.from({ length: 200 }, (_, i) => ({ kind: 'message', role: 'user', text: `早先交流记录${i}`, at }))
  const sampled = selectGrowthWindow([...history, ...events], { nowMs: now, options, fresh: ready().fresh })
  assert.equal(sampled.length, 60)
  assert.deepEqual(sampled.slice(-5).map(m => m.text), events.map(m => m.text))
  assert.equal(ready().code, undefined)
  state.stats.userTurns = 19
  assert.equal(ready().code, 'too-early')
  state.stats.userTurns = 25
  events[0].text = events[1].text
  assert.equal(ready().code, 'insufficient-evidence')
  events[0].text = '嗯'
  assert.equal(ready().pending, 4)
  for (const axis of Object.values(state.traits)) axis.pinned = true
  assert.equal(ready().code, 'pinned')
  state.traits.rigor.pinned = false
  events[0].text = '喜欢仔细看资料'
  events.push({ kind: 'growth', axis: 'rigor', delta: 0.06, at })
  assert.equal(ready().code, 'daily-cap')
})

test('growth: 无计数文件只建立基线，之后按新证据和轮次门槛触发', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-growth-auto-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let state = agedState()
  let events = [{
    kind: 'message', role: 'user', text: '你就直接说，别绕弯子',
    at: new Date().toISOString(), id: 'm1', session: 's1',
  }]
  const recorded = []
  let calls = 0
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
      if (key === 'llm') {
        return {
          stream: () => {
            calls += 1
            return (async function* () {
              yield {
                type: 'text-delta',
                text: JSON.stringify({
                  growth: [{ axis: 'directness', delta: 0.02, evidence: '别绕弯子', gist: '喜欢直说' }],
                }),
              }
            })()
          },
        }
      }
      return undefined
    },
  }
  const review = createGrowthReview(ctx, {
    cfg: { growthReview: { enabled: true, everyTurns: 30, idleMinutes: 0, maxPerDay: 10 } },
    dataDir: dir,
    refresh: () => ({ state, scan: { events } }),
    record: (draft) => {
      recorded.push(draft)
      const event = { id: `g${recorded.length}`, at: new Date().toISOString(), ...draft }
      events = [...events, event]
      applyEvent(state, event)
    },
    log: { info() {}, warn() {} },
  })
  t.after(() => review.dispose())

  review.onTurnEnd()
  await wait(40)
  assert.equal(calls, 0, '首次没有计数文件不能翻旧账')
  assert.equal(recorded.length, 0)
  assert.equal(review.status().lastAt, null)
  let counter = JSON.parse(readFileSync(join(dir, 'runtime', 'growth-review.json'), 'utf8'))
  assert.equal(counter.lastTurn, 25)

  review.onTurnEnd()
  await wait(20)
  assert.equal(calls, 0, '同一回合数再触发：没有新对话，不再跑')

  state.stats.userTurns = 30
  for (let n = 0; n < 5; n++) events.push({ kind: 'message', role: 'user', text: `请保持直接${n}`, at: new Date().toISOString(), id: `u${n}` })
  assert.equal(review.status().pending, 5)
  review.onTurnEnd()
  await wait(20)
  assert.equal(calls, 0, '新增 5 轮未到 30 轮门槛，不跑')

  state.stats.userTurns = 55
  review.onTurnEnd()
  await wait(40)
  assert.equal(calls, 1, '累计满 30 轮在回合结束时触发')
  assert.equal(recorded.length, 1)
  assert.equal(review.status().pending, 0)
  counter = JSON.parse(readFileSync(join(dir, 'runtime', 'growth-review.json'), 'utf8'))
  assert.equal(counter.lastTurn, 55)
})
