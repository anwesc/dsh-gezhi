/**
 * 设置页「整理这个范围」：只动选中的全局或工作区，不把别的范围卷进来。
 * 用假的 ctx / record 调 createConsolidation，不连模型也不碰真实数据目录。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createUsageLedger } from '../src/wire/usageLedger.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { completeWithMeta, createConsolidation } from '../src/wire/consolidate.js'
import { applyEvent, emptyState } from '../src/replay.js'

const DAY_MS = 24 * 60 * 60 * 1000
const WS_A = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const WS_B = 'bbbbbbbbbbbbbbbbbbbbbbbb'

function oldPage(path, extra = {}) {
  return {
    path,
    title: `标题 ${path}`,
    gist: `${path} 的要点`,
    content: `${path} 的正文内容`,
    updatedAt: new Date(Date.now() - 90 * DAY_MS).toISOString(),
    tags: ['部署'],
    ...extra,
  }
}

function makeState(pages) {
  return { ...emptyState(), pages: Object.fromEntries(pages.map((page) => [page.path, page])) }
}

function harness(ctx, state, overrides = {}) {
  const drafts = []
  const dataDir = mkdtempSync(join(tmpdir(), 'personality-organize-'))
  mkdirSync(join(dataDir, 'runtime'), { recursive: true })
  const consolidations = createConsolidation(ctx ?? {}, {
    cfg: { distill: {}, memory: {}, ...overrides },
    dataDir,
    refresh: () => ({ state }),
    record: (draft) => {
      const event = { ...draft, at: new Date().toISOString() }
      drafts.push(event)
      applyEvent(state, event)
    },
    log: { info() {}, warn() {} },
  })
  return { consolidate: consolidations, drafts, dataDir }
}

const fakeModel = {
  get(name) {
    if (name === 'llm') {
      return {
        async *stream() {
          yield { type: 'text-delta', text: '- 部署脚本的约定一直没变\n- 上线前先跑检查' }
        },
      }
    }
    if (name === 'agentDefaultModel') {
      return { currentSelection: () => ({ provider: 'fake', model: 'fake' }) }
    }
    return null
  },
}

test('维护：候选固定、关闭空闲或取消计时立即释放预留', t => {
  const state = makeState(['a', 'b', 'c'].map(key => oldPage(key, { scope: 'global' })))
  const distill = { idleMinutes: 30 }
  const { consolidate, dataDir } = harness(fakeModel, state, { distill })
  t.after(() => { consolidate.dispose(); rmSync(dataDir, { recursive: true, force: true }) })
  assert.equal(consolidate.armDistill(), true)
  assert.deepEqual(consolidate.maintenanceDue(), ['distill'])
  state.pages.b.pinned = true
  assert.deepEqual(consolidate.maintenanceDue(), [])
  state.pages.b.pinned = false
  distill.idleMinutes = 0
  assert.deepEqual(consolidate.maintenanceDue(), [])
  distill.idleMinutes = 30
  consolidate.cancelIdle()
  assert.deepEqual(consolidate.maintenanceDue(), [])
})

test('模型准备期间取消或关掉功能，不扣额度、不发起流', async () => {
  for (const cancel of ['abort', 'disable']) {
    let active = true
    const controller = new AbortController()
    const target = { slot: { resolve: route => ({ route }) }, llm: { prepareCall() {
      if (cancel === 'abort') controller.abort()
      else active = false
      return { stream: () => assert.fail('不应发起请求') }
    } } }
    const ledger = { check() {}, begin: () => assert.fail('不应占额') }
    await assert.rejects(completeWithMeta(target, { ledger, signal: controller.signal, isActive: () => active }), { name: 'AbortError' })
  }
})

test('自动巩固：在途卸载、关闭、固定页均丢弃迟到结果，但保留发起次数和用量', async t => {
  for (const action of ['dispose', 'disable', 'pin', 'normal']) {
    const state = makeState(['a', 'b', 'c'].map(key => oldPage(key, { scope: 'global' })))
    const distill = { enabled: true }
    const ctx = { get(name) {
      if (name !== 'llm') return fakeModel.get(name)
      return { async *stream() {
        yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 4 } }
        if (action === 'dispose') consolidate.dispose()
        if (action === 'disable') distill.enabled = false
        if (action === 'pin') state.pages.a.pinned = true
        yield* fakeModel.get('llm').stream()
      } }
    } }
    const { consolidate, drafts, dataDir } = harness(ctx, state, { distill })
    t.after(() => { consolidate.dispose(); rmSync(dataDir, { recursive: true, force: true }) })
    await consolidate.runDistill()
    const snapshot = createUsageLedger({ dataDir }).snapshot()
    assert.equal(snapshot.tasks.distill.auto, 1)
    assert.equal(snapshot.tasks.distill.input, 20)
    assert.equal(drafts.length, Number(action === 'normal'))
    assert.equal(snapshot.trend.at(-1).effective, Number(action === 'normal'))
  }
})

test('依据：频繁回合不会推迟检查；设为零时仅执行本地核对', (t) => {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const basis = { enabled: true, checkMinutes: 120 }
  const state = makeState([oldPage('notes/test', { basis: { path: join(tmpdir(), 'missing-gezhi-basis.txt'), at: 1 } })])
  const { consolidate, drafts, dataDir } = harness(fakeModel, state, { basis, distill: { enabled: false } })
  t.after(() => { consolidate.dispose(); rmSync(dataDir, { recursive: true, force: true }) })
  consolidate.onTurnEnd()
  t.mock.timers.tick(90 * 60000)
  consolidate.onTurnEnd()
  assert.equal(drafts.length, 0)
  t.mock.timers.tick(30 * 60000)
  assert.equal(drafts.length, 1)
  assert.equal(consolidate.status().basis.lastAt, new Date(start + 120 * 60000).toISOString())
  basis.checkMinutes = 0
  state.pages['notes/test'].basis.path = join(dataDir, 'runtime', 'maintenance.json')
  consolidate.onTurnEnd()
  assert.equal(consolidate.status().basis.reason, '仅本地检查')
  assert.equal(drafts.at(-1).state, 'changed')
  assert.deepEqual(consolidate.maintenanceDue(), [])
})

test('organizeScope: 没有模型时按范围做确定性合并，别的范围不动', async (t) => {
  const state = makeState([
    oldPage('notes/a1', { scope: 'workspace', workspace: WS_A }),
    oldPage('notes/a2', { scope: 'workspace', workspace: WS_A }),
    oldPage('notes/a3', { scope: 'workspace', workspace: WS_A }),
    oldPage('notes/b1', { scope: 'workspace', workspace: WS_B }),
    oldPage('notes/b2', { scope: 'workspace', workspace: WS_B }),
    oldPage('notes/b3', { scope: 'workspace', workspace: WS_B }),
  ])
  const { consolidate, drafts, dataDir } = harness(null, state)
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  // 全局里没东西，不该借工作区的页来整理
  const empty = await consolidate.organizeScope({ scope: 'global' })
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'empty')
  assert.equal(drafts.length, 0)

  const done = await consolidate.organizeScope({ scope: 'workspace', workspace: WS_A })
  assert.equal(done.ok, true)
  assert.equal(done.mode, 'defrag')
  assert.equal(done.pages, 3)
  assert.equal(drafts.length, 1)
  const draft = drafts[0]
  assert.equal(draft.kind, 'fold')
  assert.equal(draft.scope, 'workspace')
  assert.equal(draft.workspace, WS_A)
  assert.deepEqual([...draft.from].sort(), ['notes/a1', 'notes/a2', 'notes/a3'])
  assert.ok(state.pages[draft.into])
  assert.equal(state.pages[draft.into].scope, 'workspace')
  assert.equal(state.pages[draft.into].workspace, WS_A)
  // B 的三条原样还在；它的摘要页里不该出现 A 的内容
  for (const path of ['notes/b1', 'notes/b2', 'notes/b3']) {
    assert.ok(state.pages[path])
    assert.equal(state.pages[path].supersededBy, undefined)
  }
  assert.ok(String(draft.content).includes('notes/a1 的要点'))
  assert.ok(!String(draft.content).includes('notes/b1'))

  // 第二次点 A 没新东西可整理，不会把刚生成的摘要又折进去
  const again = await consolidate.organizeScope({ scope: 'workspace', workspace: WS_A })
  assert.equal(again.ok, false)
  assert.equal(drafts.length, 1)

  const doneB = await consolidate.organizeScope({ scope: 'workspace', workspace: WS_B })
  assert.equal(doneB.ok, true)
  assert.equal(drafts.length, 2)
  assert.deepEqual([...drafts[1].from].sort(), ['notes/b1', 'notes/b2', 'notes/b3'])
})

test('organizeScope: 候选够多时用手动模型整理，次数不计入自动额度', async (t) => {
  const state = makeState([
    oldPage('notes/a1', { scope: 'workspace', workspace: WS_A }),
    oldPage('notes/a2', { scope: 'workspace', workspace: WS_A }),
    oldPage('notes/a3', { scope: 'workspace', workspace: WS_A }),
  ])
  const { consolidate, drafts, dataDir } = harness(fakeModel, state)
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  const result = await consolidate.organizeScope({ scope: 'workspace', workspace: WS_A })
  assert.equal(result.ok, true)
  assert.equal(result.mode, 'distill')
  assert.equal(result.pages, 3)
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].scope, 'workspace')
  assert.equal(drafts[0].workspace, WS_A)
  assert.match(drafts[0].content, /部署脚本的约定一直没变/)
  assert.equal(drafts[0].from.length, 3)

  // 手动整理不写自动巩固的每日计数
  const { existsSync } = await import('node:fs')
  const counterFile = join(dataDir, 'runtime', 'distill.json')
  assert.equal(existsSync(counterFile), false)
})

test('organizeScope: 不认识的范围直接拒绝', async (t) => {
  const state = makeState([])
  const { consolidate, dataDir } = harness(null, state)
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  for (const target of [{ scope: 'nope' }, { scope: 'workspace' }, { scope: 'workspace', workspace: '不是 id' }, null]) {
    const result = await consolidate.organizeScope(target)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid')
  }
})

async function until(check, timeoutMs = 1500) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return Boolean(check())
}

test('全局溢出不抢跑：等空闲，用户发言取消，再次空闲后优先处理全局', async (t) => {
  const state = makeState([
    oldPage('notes/g1', { scope: 'global' }),
    oldPage('notes/g2', { scope: 'global' }),
    oldPage('notes/g3', { scope: 'global' }),
    oldPage('notes/a1', { scope: 'workspace', workspace: WS_A }),
  ])
  const { consolidate, drafts, dataDir } = harness(fakeModel, state, {
    memory: { globalMaxChars: 10, hideBelow: 0, strongThreshold: 0, autoDefrag: true },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 0.001 },
  })
  t.after(() => {
    consolidate.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  })

  consolidate.onTurnEnd()
  assert.deepEqual(consolidate.maintenanceDue(), ['distill'])
  assert.equal(consolidate.status().distill.reason, '等待空闲')
  consolidate.cancelIdle()
  assert.deepEqual(consolidate.maintenanceDue(), [])
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(drafts.length, 0)
  consolidate.onTurnEnd()
  assert.ok(await until(() => drafts.length === 1), '模型整理应该在后台落成一条折叠事件')
  assert.equal(consolidate.status().distill.reason, '整理完成')
  const draft = drafts[0]
  assert.equal(draft.scope, 'global')
  assert.equal(draft.why, undefined, '走的是模型蒸馏而不是确定性合并')
  assert.deepEqual([...draft.from].sort(), ['notes/g1', 'notes/g2', 'notes/g3'])
  assert.match(draft.content, /部署脚本的约定一直没变/)
  assert.equal(state.pages['notes/a1'].supersededBy ?? null, null)
  const counter = JSON.parse(readFileSync(join(dataDir, 'runtime', 'distill.json'), 'utf8'))
  assert.equal(counter.count, 1)
})

test('自动巩固: 模型不可用或当日次数用完时不写事件；空闲调度关闭时不触发', async (t) => {
  const pages = [
    oldPage('notes/g1', { scope: 'global' }),
    oldPage('notes/g2', { scope: 'global' }),
    oldPage('notes/g3', { scope: 'global' }),
  ]
  const state = makeState(pages)
  const { consolidate, drafts, dataDir } = harness(null, state, {
    memory: { globalMaxChars: 10, hideBelow: 0, strongThreshold: 0, autoDefrag: false },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 1 },
  })
  t.after(() => {
    consolidate.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  })

  consolidate.onTurnEnd()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(drafts.length, 0)

  const limitState = makeState(pages)
  const limited = harness(fakeModel, limitState, {
    memory: { globalMaxChars: 10, hideBelow: 0, strongThreshold: 0, autoDefrag: false },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 1 },
  })
  t.after(() => {
    limited.consolidate.dispose()
    rmSync(limited.dataDir, { recursive: true, force: true })
  })
  const ledger = createUsageLedger({ dataDir: limited.dataDir, cfg: { distill: { maxPerDay: 2 } } })
  ledger.begin('distill')({})
  ledger.begin('distill')({})
  limited.consolidate.onTurnEnd()
  assert.match(limited.consolidate.status().distill.reason, /上限/)
  assert.deepEqual(limited.consolidate.maintenanceDue(), [])
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(limited.drafts.length, 0)

  // 索引装得下（预算足够）时，哪怕有候选也不该自动调模型
  const roomy = makeState(pages)
  const plenty = harness(fakeModel, roomy, {
    memory: { globalMaxChars: 9999, hideBelow: 0, strongThreshold: 0, autoDefrag: false },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 0 },
  })
  t.after(() => {
    plenty.consolidate.dispose()
    rmSync(plenty.dataDir, { recursive: true, force: true })
  })
  plenty.consolidate.onTurnEnd()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(plenty.drafts.length, 0)
})

test('onTurnEnd: 整理页占比超预算但不足 20 页时不再合并，也不自动腾位与巩固', async (t) => {
  const oldAt = new Date(Date.now() - 90 * DAY_MS).toISOString()
  const foldOf = (path, workspace) => ({
    path, kind: 'fold', title: `摘要 ${path}`, content: `- ${path} 的约定`, gist: `${path} 的要点`,
    tags: ['工作记录'], salience: 2, scope: 'workspace', workspace, updatedAt: oldAt, at: oldAt,
  })
  const state = makeState([
    foldOf('digest/a1', WS_A),
    foldOf('digest/a2', WS_A),
    foldOf('digest/a3', WS_A),
    foldOf('digest/b1', WS_B),
    oldPage('notes/g1', { scope: 'global' }),
    oldPage('notes/g2', { scope: 'global' }),
    oldPage('notes/g3', { scope: 'global' }),
  ])
  const { consolidate, drafts, dataDir } = harness(fakeModel, state, {
    memory: { globalMaxChars: 10, hideBelow: 0, strongThreshold: 0, autoDefrag: true },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 0 },
    basis: { enabled: false },
    worklog: { digestRetainDays: 0 },
  })
  t.after(() => {
    consolidate.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  })

  // 4 条整理页 / 7 条可见页 = 57%：自动腾位和自动巩固都该让路
  consolidate.autoDefragIndex()
  await consolidate.runDistill()
  assert.equal(drafts.length, 0)

  consolidate.onTurnEnd()
  assert.equal(drafts.length, 0)
  for (let i = 0; i < 16; i++) state.pages[`digest/p${i}`] = { ...foldOf(`digest/p${i}`, WS_B), pinned: true }
  consolidate.onTurnEnd()
  assert.equal(drafts.length, 1)
  const draft = drafts[0]
  assert.equal(draft.kind, 'fold')
  assert.equal(draft.why, 'auto-fold-budget')
  assert.equal(draft.scope, 'workspace')
  assert.equal(draft.workspace, WS_A)
  assert.deepEqual([...draft.from].sort(), ['digest/a1', 'digest/a2', 'digest/a3'])
  assert.ok(!String(draft.content).includes('digest/b1'), '不跨范围合并')
  for (const path of ['notes/g1', 'notes/g2', 'notes/g3']) {
    assert.equal(state.pages[path].supersededBy ?? null, null, '普通页没被趁机动')
  }
  assert.equal(state.pages['digest/b1'].supersededBy ?? null, null)
})

test('onTurnEnd: 整理页超预算一天最多合并两组，冷却期间不再合并', (t) => {
  const oldAt = new Date(Date.now() - 90 * DAY_MS).toISOString()
  const foldOf = (path, workspace) => ({
    path, kind: 'fold', title: `摘要 ${path}`, content: `- ${path} 的约定`, gist: `${path} 的要点`,
    tags: ['工作记录'], salience: 2, scope: 'workspace', workspace, updatedAt: oldAt, at: oldAt,
  })
  const state = makeState([
    foldOf('digest/a1', WS_A),
    foldOf('digest/a2', WS_A),
    foldOf('digest/a3', WS_A),
    foldOf('digest/b1', WS_B),
    foldOf('digest/b2', WS_B),
    foldOf('digest/b3', WS_B),
    ...Array.from({ length: 16 }, (_, i) => foldOf(`digest/w${i}`, `other-${i}`)),
    oldPage('notes/g1', { scope: 'global' }),
    oldPage('notes/g2', { scope: 'global' }),
    oldPage('notes/g3', { scope: 'global' }),
  ])
  const { consolidate, drafts, dataDir } = harness(fakeModel, state, {
    memory: { globalMaxChars: 10, hideBelow: 0, strongThreshold: 0, autoDefrag: true },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 0 },
    basis: { enabled: false },
    worklog: { digestRetainDays: 0 },
  })
  t.after(() => {
    consolidate.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  })

  consolidate.onTurnEnd()
  assert.equal(drafts.length, 2, '一个回合合并两组：A 组 3→1 后仍 >50%，继续合 B 组')
  assert.deepEqual(drafts.map((draft) => draft.why), ['auto-fold-budget', 'auto-fold-budget'])
  assert.deepEqual(
    drafts.map((draft) => [...draft.from].sort()).map((from) => from.join(',')),
    ['digest/a1,digest/a2,digest/a3', 'digest/b1,digest/b2,digest/b3'],
  )
  for (let i = 0; i < 3; i++) state.pages[`digest/m${i}`] = foldOf(`digest/m${i}`, WS_A)
  consolidate.onTurnEnd()
  assert.equal(drafts.length, 2)
})

test('autoArchiveWorklogFolds: 超期的可见工作记录整理页软删，其它不动', (t) => {
  const oldAt = new Date(Date.now() - 90 * DAY_MS).toISOString()
  const recentAt = new Date(Date.now() - DAY_MS).toISOString()
  const foldOf = (path, extra = {}) => ({
    path, kind: 'fold', title: `摘要 ${path}`, content: `- ${path} 的约定`, gist: `${path} 的要点`,
    tags: ['工作记录'], salience: 2, scope: 'workspace', workspace: WS_A, updatedAt: oldAt, at: oldAt,
    ...extra,
  })
  const state = makeState([
    foldOf('digest/old-worklog'),
    foldOf('digest/recent-worklog', { updatedAt: recentAt, at: recentAt }),
    foldOf('digest/pinned-worklog', { pinned: true }),
    foldOf('digest/old-project', { tags: ['项目'] }),
    oldPage('notes/n1', { scope: 'global' }),
  ])
  const { consolidate, drafts, dataDir } = harness(null, state, {
    basis: { enabled: false }, distill: { enabled: false, idleMinutes: 0 },
    worklog: { digestRetainDays: 60 },
  })
  t.after(() => {
    consolidate.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  })

  assert.equal(consolidate.autoArchiveWorklogFolds(), 1)
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].kind, 'forget')
  assert.equal(drafts[0].path, 'digest/old-worklog')
  assert.match(drafts[0].why, /自动归档：工作记录摘要超过保留期（60 天）/)
  assert.ok(state.pages['digest/old-worklog'].forgottenAt)
  for (const path of ['digest/recent-worklog', 'digest/pinned-worklog', 'digest/old-project']) {
    assert.equal(state.pages[path].forgottenAt ?? null, null, `${path} 不该被归档`)
  }
})

test('autoUnfoldLegacy: 自动拆回混范围的旧摘要，来源恢复、摘要软删', (t) => {
  const oldAt = new Date(Date.now() - 60 * DAY_MS).toISOString()
  const state = makeState([
    {
      path: 'projects/a/old', title: 'A', content: 'A 正文', gist: 'A 要点', tags: [], salience: 2,
      scope: 'workspace', workspace: WS_A, updatedAt: oldAt, at: oldAt, supersededBy: 'digest/old',
    },
    {
      path: 'notes/b/old', title: 'B', content: 'B 正文', gist: 'B 要点', tags: [], salience: 2,
      scope: 'workspace', workspace: WS_B, updatedAt: oldAt, at: oldAt, supersededBy: 'digest/old',
    },
    {
      path: 'digest/old', kind: 'fold', title: '旧摘要', content: '- 旧摘要', gist: '旧摘要', tags: [], salience: 2,
      scope: 'global', workspace: null, sources: ['projects/a/old', 'notes/b/old'], updatedAt: oldAt, at: oldAt,
    },
  ])
  const { consolidate, drafts, dataDir } = harness(null, state, {
    basis: { enabled: false }, distill: { enabled: false, idleMinutes: 0 },
  })
  t.after(() => {
    consolidate.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  })

  assert.equal(consolidate.autoUnfoldLegacy(), 1)
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].kind, 'unfold')
  assert.equal(drafts[0].path, 'digest/old')
  assert.deepEqual([...drafts[0].from].sort(), ['notes/b/old', 'projects/a/old'])
  assert.ok(state.pages['digest/old'].forgottenAt)
  assert.equal(state.pages['projects/a/old'].supersededBy, null)
  assert.equal(state.pages['notes/b/old'].supersededBy, null)
})
