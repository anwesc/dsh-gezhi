/**
 * 设置页「整理这个范围」：只动选中的全局或工作区，不把别的范围卷进来。
 * 用假的 ctx / record 调 createConsolidation，不连模型也不碰真实数据目录。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createConsolidation } from '../src/wire/consolidate.js'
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

test('armGlobalDistill: 全局索引被字数挤出时用模型整理，只动全局，优先于确定性合并', async (t) => {
  const state = makeState([
    oldPage('notes/g1', { scope: 'global' }),
    oldPage('notes/g2', { scope: 'global' }),
    oldPage('notes/g3', { scope: 'global' }),
    oldPage('notes/a1', { scope: 'workspace', workspace: WS_A }),
  ])
  const { consolidate, drafts, dataDir } = harness(fakeModel, state, {
    memory: { globalMaxChars: 10, hideBelow: 0, strongThreshold: 0, autoDefrag: true },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 0 },
  })
  t.after(() => {
    consolidate.dispose()
    rmSync(dataDir, { recursive: true, force: true })
  })

  consolidate.onTurnEnd()
  assert.ok(await until(() => drafts.length === 1), '模型整理应该在后台落成一条折叠事件')
  const draft = drafts[0]
  assert.equal(draft.scope, 'global')
  assert.equal(draft.why, undefined, '走的是模型蒸馏而不是确定性合并')
  assert.deepEqual([...draft.from].sort(), ['notes/g1', 'notes/g2', 'notes/g3'])
  assert.match(draft.content, /部署脚本的约定一直没变/)
  assert.equal(state.pages['notes/a1'].supersededBy ?? null, null)
  const counter = JSON.parse(readFileSync(join(dataDir, 'runtime', 'distill.json'), 'utf8'))
  assert.equal(counter.count, 1)
})

test('armGlobalDistill: 模型不可用或当日次数用完时不写事件；全局不排队时不触发', async (t) => {
  const pages = [
    oldPage('notes/g1', { scope: 'global' }),
    oldPage('notes/g2', { scope: 'global' }),
    oldPage('notes/g3', { scope: 'global' }),
  ]
  const state = makeState(pages)
  const { consolidate, drafts, dataDir } = harness(null, state, {
    memory: { globalMaxChars: 10, hideBelow: 0, strongThreshold: 0, autoDefrag: false },
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 0 },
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
    distill: { enabled: true, minCandidates: 3, maxPerDay: 2, idleMinutes: 0 },
  })
  t.after(() => {
    limited.consolidate.dispose()
    rmSync(limited.dataDir, { recursive: true, force: true })
  })
  const today = new Date()
  const pad = (number) => String(number).padStart(2, '0')
  const day = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
  mkdirSync(join(limited.dataDir, 'runtime'), { recursive: true })
  writeFileSync(join(limited.dataDir, 'runtime', 'distill.json'), JSON.stringify({ day, count: 2 }), 'utf8')
  limited.consolidate.onTurnEnd()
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

test('onTurnEnd: 整理页占比超预算时先合并同范围整理页，并闸住自动腾位与自动巩固', async (t) => {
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

test('onTurnEnd: 整理页超预算时同一回合内循环合并，直到降回 50% 以内', (t) => {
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
  // 6 条整理页 / 9 条可见页 → 合并 A(3→1) 后 4/7，再合并 B(3→1) 后 2/5
  const pages = Object.values(state.pages).filter((page) => !page.forgottenAt && !page.supersededBy)
  assert.equal(pages.filter((page) => page.kind === 'fold').length, 2)
  assert.equal(pages.length, 5)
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
