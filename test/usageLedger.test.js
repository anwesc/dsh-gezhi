import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUsageLedger } from '../src/wire/usageLedger.js'
import { completeWithMeta, createConsolidation } from '../src/wire/consolidate.js'

function fixture(t, cfg = {}, maintenanceDue) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gezhi-usage-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  let clock = new Date(2026, 5, 1, 23, 58).getTime()
  const open = () => createUsageLedger({ dataDir, cfg, maintenanceDue, now: () => clock })
  return { open, cfg, dataDir, tick: ms => { clock += ms }, ...open() }
}

const blocked = { code: 'BUDGET_BLOCKED' }

test('预算：最后一额只在有可执行维护需求时预留，事务里重查', t => {
  let due = []
  const ledger = fixture(t, { background: { maxPerDay: 2 } }, () => due)
  ledger.begin('growthReview')({})
  ledger.check('userReview')
  due = ['distill']
  assert.equal(ledger.snapshot().reserved, true)
  assert.throws(() => ledger.begin('userReview'), /预留/)
  ledger.begin('userReview', true)({})
  ledger.cfg.distill = { maxPerDay: 0 }
  assert.equal(ledger.snapshot().reserved, false)
  due = ['basis']
  ledger.begin('basis')({})
  assert.equal(ledger.snapshot().reserved, false)
  ledger.cfg.background.maxPerDay = 3
  assert.equal(ledger.snapshot().reserved, false)
  ledger.begin('userReview')({})
})

test('趋势：连续七个本地日期，零和未知分开；跨午夜结算回到发起日', t => {
  const ledger = fixture(t)
  const finish = ledger.begin('growthReview')
  ledger.begin('basis')({ input: 1, output: 0 })
  ledger.tick(120000)
  finish({ input: 3, failed: true })
  ledger.begin('userReview', true)({ output: 5 })
  const { trend } = ledger.open().snapshot()
  assert.equal(trend.length, 7)
  assert.equal(trend[0].date, '2026-05-27')
  assert.equal(trend[0].auto, 0)
  assert.deepEqual(trend[5], { date: '2026-06-01', auto: 2, manual: 0, failed: 1, input: 4, output: 0, missingInput: 0, missingOutput: 1, tracked: 2, effective: 0 })
  assert.deepEqual(trend[6], { date: '2026-06-02', auto: 0, manual: 1, failed: 0, input: 0, output: 5, missingInput: 1, missingOutput: 0, tracked: 1, effective: 0 })
  ledger.tick(6 * 86400000)
  assert.equal(ledger.snapshot().trend[0].date, '2026-06-02')
})

test('用量：未跟踪的历史保留原计量起点；同毫秒多次结算跨午夜仍计入发起日', async t => {
  const ledger = fixture(t)
  assert.equal(ledger.snapshot().meteredSince, null)
  const old = ledger.begin('userReview')
  old({ input: 20, output: 30 })
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(ledger.dataDir, 'runtime', 'usage.sqlite'))
  try { db.exec('DROP TABLE outcomes') } finally { db.close() }
  assert.equal(ledger.snapshot().trend.at(-1).tracked, 0)
  const first = ledger.begin('userReview', true)
  const second = ledger.begin('userReview', true)
  assert.equal(first.startedAt, second.startedAt)
  ledger.tick(120000)
  for (const settle of [first, second]) {
    settle({ input: 1, output: 2 })
    assert.ok(ledger.markEffective('userReview', settle.startedAt))
  }
  const snapshot = ledger.open().snapshot()
  assert.equal(snapshot.meteredSince, '2026-06-01')
  const day = snapshot.trend.at(-2)
  assert.deepEqual([day.tracked, day.effective, day.input], [2, 2, 22])
  assert.equal(snapshot.lastEffectiveAt.userReview, new Date(first.startedAt + 120000).toISOString())
})

test('维护需求消失、禁用复核或正在冷却时，释放最后一额', t => {
  let due = ['basis']
  const ledger = fixture(t, { background: { maxPerDay: 2 }, basis: { maxPerDay: 2 } }, () => due)
  ledger.begin('growthReview')({})
  assert.equal(ledger.snapshot().reserved, true)
  due = []
  assert.equal(ledger.snapshot().reserved, false)
  due = ['basis']
  ledger.cfg.basis.maxReviews = 0
  assert.equal(ledger.snapshot().reserved, false)
  ledger.cfg.basis.maxReviews = 1
  ledger.begin('basis')({ failed: true })
  ledger.cfg.background.maxPerDay = 3
  assert.equal(ledger.snapshot().reserved, false)
  ledger.begin('userReview')({})
})

test('依据复核：单次为零只做本地检查，调高后逐条受每日上限约束', async t => {
  const ledger = fixture(t, { basis: { maxReviews: 0, maxPerDay: 1 } })
  const file = join(ledger.dataDir, 'sample.txt')
  writeFileSync(file, 'updated')
  const pages = ['one', 'two'].map(path => ({ path, title: path, basis: { path: file, at: 1 } }))
  const events = []
  let calls = 0
  const llm = { async *stream() {
    calls++
    yield { type: 'text-delta', text: 'keep' }
    yield { type: 'usage', usage: { inputTokens: 23, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } }
  const ctx = { get: key => key === 'llm' ? llm : { currentSelection: () => ({ provider: 'test', model: 'test' }) } }
  const runner = createConsolidation(ctx, { ledger, cfg: ledger.cfg, dataDir: ledger.dataDir,
    refresh: () => ({ state: { pages } }), record: event => events.push(event), log: {} })
  t.after(() => runner.dispose())
  await runner.runBasisCheck()
  assert.equal(events.filter(e => e.state === 'changed').length, 2)
  assert.equal(calls, 0)
  ledger.cfg.basis.maxReviews = 2
  await runner.runBasisCheck()
  assert.equal(calls, 1)
  assert.equal(ledger.snapshot().tasks.basis.input, 23)
})

test('模型流：最后一次用量快照含缓存、不重复加推理，失败仍保留已知用量', async t => {
  const ledger = fixture(t)
  const target = { llm: { async *stream() {
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'usage', usage: { inputTokens: 8, cacheReadTokens: 11, cacheWriteTokens: 3, outputTokens: 9, reasoningTokens: 4, totalTokens: 31 } }
    yield { type: 'finish', reason: { kind: 'error' } }
  } } }
  await assert.rejects(completeWithMeta(target, { ledger, task: 'growthReview' }), /error/)
  const item = ledger.snapshot().tasks.growthReview
  assert.deepEqual([item.auto, item.failed, item.input, item.output], [1, 1, 22, 9])
  await assert.rejects(completeWithMeta(target, { ledger, task: 'growthReview' }), blocked)
  assert.equal(ledger.snapshot().tasks.growthReview.auto, 1)
})

test('模型流：并发争最后一个名额仅发起一次，手动无回报与真实零区分', async t => {
  const ledger = fixture(t, { background: { maxPerDay: 1 } })
  let calls = 0
  const target = { llm: { async *stream() {
    if (++calls === 1) yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } } }
  const call = (task, manual = false) => completeWithMeta(target, { ledger, task, manual })
  const results = await Promise.allSettled([call('distill'), call('basis')])
  assert.equal(calls, 1)
  assert.equal(results[1].reason.code, 'BUDGET_BLOCKED')
  await call('distill', true)
  const item = ledger.snapshot().tasks.distill
  assert.deepEqual([item.auto, item.manual, item.missingInput, item.missingOutput], [1, 1, 1, 1])
})

test('模型流：准备失败不扣额，迭代中断计失败和部分未知', async t => {
  const ledger = fixture(t)
  const target = { slot: { resolve: route => ({ route }) }, llm: { prepareCall() { throw new Error('准备失败') } } }
  const options = { ledger, task: 'userReview' }
  await assert.rejects(completeWithMeta(target, options), /准备失败/)
  assert.equal(ledger.snapshot().tasks.userReview.auto, 0)
  target.llm.prepareCall = () => ({ async *stream() {
    yield { type: 'usage', usage: { inputTokens: 10 } }
    throw new Error('中断')
  } })
  await assert.rejects(completeWithMeta(target, options), /中断/)
  const item = ledger.snapshot().tasks.userReview
  assert.deepEqual([item.auto, item.failed, item.input, item.missingOutput], [1, 1, 10, 1])
})

test('用量：请求前先占额，跨实例按总数和分项限流，逆序结算与重复结算安全', t => {
  const a = fixture(t)
  const b = a.open()
  assert.equal(a.snapshot().date, '2026-06-01')
  a.check('basis')
  b.check('basis')
  assert.equal(existsSync(join(a.dataDir, 'runtime')), false)
  const first = a.begin('userReview')
  const second = b.begin('userReview')
  assert.throws(() => a.begin('userReview'), blocked)
  assert.equal(b.snapshot().tasks.userReview.missingInput, 2)
  second({ input: 0, output: 4 })
  first({ input: 30, output: null })
  first({ input: 30, output: 4 })
  assert.deepEqual(a.open().snapshot().tasks.userReview, {
    limit: 2, auto: 2, manual: 0, input: 30, output: 4, missingInput: 0, missingOutput: 1, failed: 0, cooldownUntil: 0,
  })
  a.begin('basis')({ input: NaN, output: -1 })
  assert.throws(() => b.check('basis'), blocked)
  b.check('basis', true)
  assert.throws(() => b.begin('basis'), blocked)
  b.begin('growthReview')({})
  assert.throws(() => a.begin('distill'), blocked)
  assert.equal(a.snapshot().tasks.basis.missingOutput, 1)
  assert.equal(a.snapshot().tasks.basis.missingInput, 1)
})

test('用量：动态开关与零上限仅限制自动请求，手动记录不占自动额度', t => {
  const a = fixture(t, { background: { enabled: false } })
  assert.throws(() => a.begin('distill'), blocked)
  a.begin('distill', true)({ failed: true, input: 2 })
  a.cfg.background = { maxPerDay: 0 }
  assert.throws(() => a.begin('distill'), blocked)
  a.cfg.background.maxPerDay = 1
  a.cfg.distill = { maxPerDay: 0 }
  assert.throws(() => a.begin('distill'), blocked)
  a.cfg.distill.maxPerDay = 1
  a.begin('distill')({ output: 8 })
  a.begin('distill', true)({ output: 2 })
  const item = a.snapshot().tasks.distill
  assert.equal(item.manual, 2)
  assert.equal(item.failed, 1)
  assert.equal(item.auto, 1)
  assert.equal(item.output, 10)
})

test('用量：跨午夜仍归发起日，失败冷却跨日延续且只拦同任务自动请求', t => {
  const a = fixture(t)
  const settle = a.begin('growthReview')
  a.tick(120000)
  settle({ input: 30, failed: true })
  const next = a.open()
  assert.equal(next.snapshot().date, '2026-06-02')
  assert.equal(next.snapshot().tasks.growthReview.auto, 0)
  assert.equal(next.snapshot().tasks.growthReview.input, 0)
  assert.throws(() => next.begin('growthReview'), /冷却/)
  next.begin('growthReview', true)({})
  next.begin('distill')({})
  a.tick(-120000)
  assert.equal(a.snapshot().tasks.growthReview.input, 30)
  assert.equal(a.snapshot().tasks.growthReview.failed, 1)
  a.tick(120000 + 15 * 60000)
  next.begin('growthReview')({})
})

test('用量：无法写入时拒绝发起，结算错误不覆盖模型结果，损坏账本不重置', t => {
  const a = fixture(t)
  const finish = a.begin('basis')
  writeFileSync(join(a.dataDir, 'runtime', 'usage.sqlite'), 'broken ledger')
  assert.doesNotThrow(() => finish({ input: 1 }))
  assert.equal(a.snapshot(), null)
  assert.throws(() => a.begin('basis'), blocked)
  const b = fixture(t)
  writeFileSync(join(b.dataDir, 'runtime'), 'not a directory')
  assert.throws(() => b.begin('userReview'), blocked)
})
