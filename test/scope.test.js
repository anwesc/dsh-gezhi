import test from 'node:test'
import assert from 'node:assert/strict'

import { makeEvent } from '../src/journal.js'
import { emptyState, fold } from '../src/replay.js'
import { foldCandidates, memoryIndex, searchPages } from '../src/memory.js'
import { buildFoldDraft, distillPath, pickCandidates } from '../src/distill.js'
import { registerPersonaTools } from '../src/tools.js'
import {
  allowedScopes, eventScope, legacyWorkspaceOf, pageAllowed, pageScope, projectMatches, scopeKeyOf, workspaceKeys,
} from '../src/scope.js'
import { createProjectId, legacyProjectId, normalizeRemote, projectId } from '../src/wire/host.js'
import { worklogPath } from '../src/worklog.js'

const AT = new Date('2026-12-01T10:00:00+08:00')
const WS_A = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const WS_B = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const ws = (id) => ({ scope: 'workspace', workspace: id })

function page(path, extra = {}) {
  return { path, title: path, updatedAt: AT.toISOString(), ...extra }
}

test('scope: 旧页按路径/来源推范围，认不出或混来源算全局', () => {
  const pages = Object.fromEntries([
    page('projects/sdk/a'),
    page('worklog/2026-12-01/dsh-personality'),
    page('notes/plain'),
    page('digest/sdk-old', { kind: 'fold', sources: ['projects/sdk/a'] }),
    page('digest/mix', { kind: 'fold', sources: ['projects/sdk/a', 'projects/other/b'] }),
    page('digest/with-global', { kind: 'fold', sources: ['projects/sdk/a', 'notes/plain'] }),
    page('notes/one', ws(WS_A)),
    page('notes/also-one', { scope: 'workspace', workspace: 'not valid!' }),
  ].map((item) => [item.path, item]))
  assert.deepEqual(pageScope(pages['projects/sdk/a'], pages), { scope: 'workspace', workspace: 'legacy:sdk', legacy: true })
  assert.deepEqual(pageScope(pages['worklog/2026-12-01/dsh-personality'], pages), { scope: 'workspace', workspace: 'legacy:dsh-personality', legacy: true })
  assert.deepEqual(pageScope(pages['notes/plain'], pages), { scope: 'global', workspace: null })
  assert.deepEqual(pageScope(pages['digest/sdk-old'], pages), { scope: 'workspace', workspace: 'legacy:sdk', legacy: true })
  assert.deepEqual(pageScope(pages['digest/mix'], pages), { scope: 'global', workspace: null })
  assert.deepEqual(pageScope(pages['digest/with-global'], pages), { scope: 'global', workspace: null })
  assert.deepEqual(pageScope(pages['notes/one'], pages), { scope: 'workspace', workspace: WS_A })
  // 非法 workspace id 不给工作区，退回全局
  assert.deepEqual(pageScope(pages['notes/also-one'], pages), { scope: 'global', workspace: null })

  assert.equal(legacyWorkspaceOf(pages['notes/plain'], pages), null)
  assert.equal(scopeKeyOf(pageScope(pages['notes/one'], pages)), `workspace:${WS_A}`)
  assert.equal(scopeKeyOf(pageScope(pages['notes/plain'], pages)), 'global')
})

test('scope: workspaceKeys 认新 id 和旧目录名；allowedScopes 覆盖四种模式', () => {
  const keys = workspaceKeys(WS_A, 'D:\\work\\SDK2\\src')
  assert.ok(keys.has(WS_A))
  assert.ok(keys.has('legacy:sdk2'))
  assert.ok(keys.has('legacy:src'))
  // 没有新 id 时，空 cwd 推不出 keys → auto 不过滤
  assert.equal(allowedScopes({}), null)
  const auto = allowedScopes({ workspace: WS_A, cwd: 'D:\\work\\SDK2\\src' })
  assert.equal(auto.global, true)
  assert.ok(auto.workspaces.has(WS_A) && auto.workspaces.has('legacy:sdk2'))
  assert.equal(pageAllowed(page('a', ws(WS_A)), {}, auto), true)
  assert.equal(pageAllowed(page('a', ws(WS_B)), {}, auto), false)
  assert.equal(pageAllowed(page('a', { scope: 'global' }), {}, auto), true)

  assert.deepEqual(allowedScopes({ scope: 'global' }), { global: true, workspaces: new Set() })
  assert.equal(allowedScopes({ scope: 'all' }), null)
  assert.deepEqual(allowedScopes({ scope: 'workspace' }), { global: false, workspaces: new Set() }, '只要工作区但没有上下文时不能退化成全库')
  assert.equal(pageAllowed(page('a', ws(WS_A)), {}, allowedScopes({ scope: 'workspace', workspace: WS_B })), false)
  assert.equal(pageAllowed(page('a', { scope: 'global' }), {}, allowedScopes({ scope: 'workspace', workspace: WS_B })), false)

  assert.equal(eventScope({ scope: 'workspace', workspace: WS_A }).workspace, WS_A)
  assert.equal(eventScope({ scope: 'workspace', workspace: 'bad id' }), null)
  assert.equal(eventScope({ scope: 'global', workspace: WS_A }).workspace, null)
  assert.equal(eventScope({}), null)
})

test('scope: projectMatches 支持新 id 与旧路径哈希的别名数组', () => {
  assert.equal(projectMatches('abc', 'abc'), true)
  assert.equal(projectMatches('abc', ['abc', 'def']), true)
  assert.equal(projectMatches('abc', ['def']), false)
  assert.equal(projectMatches(null, ['abc']), false)
})

test('replay: 显式 scope 写入、更新沿用、显式改写；fold 继承同一范围，混来源回全局', () => {
  const { state } = fold([
    makeEvent('page', 'dev', { path: 'notes/a', title: 'A', content: 'one', ...ws(WS_A) }, AT),
    // 不带 scope 的更新：沿用上一版的工作区
    makeEvent('page', 'dev', { path: 'notes/a', content: 'two' }, new Date(AT.getTime() + 1000)),
    makeEvent('page', 'dev', { path: 'notes/b', title: 'B', content: 'three', ...ws(WS_B) }, AT),
    // 显式改成全局
    makeEvent('page', 'dev', { path: 'notes/b', content: 'four', scope: 'global', workspace: WS_B }, new Date(AT.getTime() + 2000)),
    makeEvent('page', 'dev', { path: 'notes/c', title: 'C', content: 'five', ...ws(WS_A) }, AT),
    makeEvent('fold', 'dev', { into: 'digest/a-1', from: ['notes/a', 'notes/c'], title: 'A+C', content: '- x' }, new Date(AT.getTime() + 3000)),
    makeEvent('fold', 'dev', { into: 'digest/mixed', from: ['notes/a', 'notes/b'], title: 'mix', content: '- y' }, new Date(AT.getTime() + 3000)),
    makeEvent('fold', 'dev', { into: 'digest/forced', from: ['notes/b'], title: 'forced', content: '- z', ...ws(WS_B) }, new Date(AT.getTime() + 3000)),
  ])
  assert.deepEqual([state.pages['notes/a'].scope, state.pages['notes/a'].workspace, state.pages['notes/a'].content], ['workspace', WS_A, 'two'])
  assert.equal(state.pages['notes/b'].scope, 'global')
  assert.equal(state.pages['notes/b'].workspace, null)
  assert.deepEqual([state.pages['digest/a-1'].scope, state.pages['digest/a-1'].workspace], ['workspace', WS_A])
  assert.deepEqual([state.pages['digest/mixed'].scope, state.pages['digest/mixed'].workspace], ['global', null])
  assert.deepEqual([state.pages['digest/forced'].scope, state.pages['digest/forced'].workspace], ['workspace', WS_B])
  // 老页没有显式字段，不会被重放凭空加上
  const old = fold([makeEvent('page', 'dev', { path: 'projects/x/a', title: 'old', content: 'c' }, AT)]).state.pages['projects/x/a']
  assert.equal('scope' in old, false)
})

test('注入分两块：全局预算/工作区预算各自独立，标题不同；global/workspace/all 模式按需取', () => {
  const at = AT.toISOString()
  const pages = Object.fromEntries([
    page('g/1', { scope: 'global', gist: '全局一', salience: 1 }),
    page('g/2', { scope: 'global', gist: '全局二', salience: 1 }),
    page('g/3', { scope: 'global', gist: '全局三', salience: 1 }),
    page('w/a', { ...ws(WS_A), gist: '工作区甲' }),
    page('w/b', { ...ws(WS_B), gist: '工作区乙' }),
    page('projects/legacy/a', { gist: '旧项目页', salience: 1 }),
  ].map((item) => [item.path, item]))
  const state = { pages }
  // 三条全局摘要共 48 字，80 字的预算只装得下两条
  const options = { strongThreshold: 0, hideBelow: 0, globalMaxChars: 80, indexMaxChars: 900 }
  const a = memoryIndex(state, AT.getTime(), '', { ...options, workspace: WS_A })
  assert.equal(a.blocks.global.lines.length, 2)
  assert.equal(a.blocks.workspace.lines.length, 1)
  assert.match(a.text, /全局·偏好、约定、长期判断/)
  assert.match(a.text, /当前工作区·这个项目的事/)
  assert.ok(a.text.indexOf('全局·偏好') < a.text.indexOf('当前工作区'))
  assert.ok(a.selected.some((x) => x.path === 'w/a'))
  assert.ok(!a.selected.some((x) => x.path === 'w/b'))
  // 旧项目页只在 cwd 段匹配时进来，且进的是工作区块
  const legacy = memoryIndex(state, AT.getTime(), '', { ...options, cwd: 'D:\\work\\legacy\\repo' })
  assert.ok(legacy.selected.some((x) => x.path === 'projects/legacy/a'))
  assert.ok(!legacy.selected.some((x) => x.path === 'w/a'))
  // 只有全局模式、全局+全部工作区（设置页预览/健康检查）
  const globalOnly = memoryIndex(state, AT.getTime(), '', { ...options, scope: 'global' })
  assert.equal(globalOnly.blocks.workspace.lines.length, 0)
  assert.equal(globalOnly.blocks.global.lines.length, 2)
  const all = memoryIndex(state, AT.getTime(), '', { ...options, scope: 'all' })
  assert.ok(all.blocks.workspace.lines.length >= 2)
  // 搜索同样按范围过滤
  assert.equal(searchPages(state, '工作区乙', 5, { workspace: WS_A }).length, 0)
  assert.equal(searchPages(state, '工作区乙', 5, { scope: 'all' }).length, 1)
  // 纯函数不带工作区上下文时保持旧行为（不过滤）；工具层总会带上下文
  assert.equal(searchPages(state, '工作区乙', 5, {}).length, 1)
  assert.equal(searchPages(state, '工作区甲', 5, { workspace: WS_A }).length, 1)
})

test('foldCandidates 按范围分桶：别的项目的 tag 不会和当前项目混在一组', () => {
  const old = '2026-01-01T00:00:00.000Z'
  const pages = Object.fromEntries([
    page('a/1', { ...ws(WS_A), tags: ['t'], salience: 3, updatedAt: old }),
    page('a/2', { ...ws(WS_A), tags: ['t'], salience: 3, updatedAt: old }),
    page('a/3', { ...ws(WS_A), tags: ['t'], salience: 3, updatedAt: old }),
    page('b/1', { ...ws(WS_B), tags: ['t'], salience: 3, updatedAt: old }),
    page('b/2', { ...ws(WS_B), tags: ['t'], salience: 3, updatedAt: old }),
    page('g/1', { scope: 'global', tags: ['t'], salience: 3, updatedAt: old }),
    page('g/2', { scope: 'global', tags: ['t'], salience: 3, updatedAt: old }),
  ].map((item) => [item.path, item]))
  const state = { pages }
  const all = foldCandidates(state, AT.getTime(), { foldAfterDays: 1, foldBelowStrength: 1, foldMinGroup: 3, workspace: WS_A })
  assert.equal(all.length, 1)
  assert.equal(all[0].tag, 't')
  assert.equal(all[0].scope, 'workspace')
  assert.equal(all[0].workspace, WS_A)
  assert.deepEqual(all[0].paths.sort(), ['a/1', 'a/2', 'a/3'])
  // B 只有 2 条、全局 2 条，都不到 3 条；A 的 3 条不会和它们混
  assert.equal(foldCandidates(state, AT.getTime(), { foldAfterDays: 1, foldBelowStrength: 1, foldMinGroup: 3, workspace: WS_B }).length, 0)
  assert.equal(foldCandidates(state, AT.getTime(), { foldAfterDays: 1, foldBelowStrength: 1, foldMinGroup: 3, scope: 'all' }).length, 1)
})

test('distill: 一次只挑一个范围；摘要继承范围；工作区摘要路径不和全局撞名', () => {
  const old = new Date('2025-01-01T00:00:00.000Z')
  const oldIso = old.toISOString()
  const pages = Object.fromEntries([
    page('a/1', { ...ws(WS_A), salience: 3, updatedAt: oldIso, tags: ['项目'] }),
    page('a/2', { ...ws(WS_A), salience: 3, updatedAt: oldIso, tags: ['项目'] }),
    page('a/3', { ...ws(WS_A), salience: 3, updatedAt: oldIso, tags: ['项目'] }),
    page('b/1', { ...ws(WS_B), salience: 3, updatedAt: oldIso, tags: ['项目'] }),
    page('g/1', { scope: 'global', salience: 3, updatedAt: oldIso, tags: ['项目'] }),
  ].map((item) => [item.path, item]))
  const state = { pages }
  const picked = pickCandidates(state, AT.getTime(), { minAgeDays: 7, maxStrength: 0.5, maxPerRun: 10 })
  assert.equal(picked.length, 3)
  assert.ok(picked.every((item) => item.scope === 'workspace' && item.workspace === WS_A))

  const draft = buildFoldDraft(state, picked, ['摘要一行', '摘要二行'], AT.getTime(), { contentMaxChars: 500 })
  assert.equal(draft.scope, 'workspace')
  assert.equal(draft.workspace, WS_A)
  assert.match(draft.into, new RegExp(`^digest/项目-\\d{8}-${WS_A.slice(0, 8)}-?\\d*$`))
  const globalPages = [pages['a/1'], page('x', { scope: 'global' })]
  assert.equal(buildFoldDraft(state, [pages['a/1']], ['ly'], AT.getTime()).scope, 'workspace')
  // 全局摘要仍用旧格式
  const gDraft = buildFoldDraft(state, [page('g/1', { scope: 'global', tags: ['项目'] })], ['- a', '- b'], AT.getTime())
  assert.equal(gDraft.scope, 'global')
  assert.equal(gDraft.workspace, null)
  assert.match(gDraft.into, /^digest\/项目-\d{8}$/)
  // 混范围直接拒绝
  assert.throws(() => buildFoldDraft(state, globalPages, ['x', 'y'], AT.getTime()), /混范围/)
  assert.equal(distillPath(state, picked, AT.getTime()).includes(WS_A.slice(0, 8)), true)
})

function rig(extra = {}) {
  const tools = []
  const events = []
  let state = emptyState()
  const rt = {
    refresh: () => ({ state }),
    record(draft) {
      const { when, ...payload } = draft
      const event = makeEvent(draft.kind, 'dev-t', payload, when instanceof Date ? when : new Date())
      events.push(event)
      state = fold(events).state
      return event
    },
    ...extra,
  }
  const ctx = { tools: { register: (tool) => tools.push(tool) } }
  registerPersonaTools(ctx, (definition) => definition, rt)
  return { tools, events, state: () => state, tool: (name) => tools.find((item) => item.name === name) }
}

const AGENT_A = { agent: { id: 'agent-a' } }
const AGENT_B = { agent: { id: 'agent-b' } }

test('tools: persona_remember 默认全局；scope=workspace 写当前工作区，没上下文时拒绝', async () => {
  const scoped = rig({
    repo: (id) => (id === 'agent-a' ? 'D:/work/sdk' : 'D:/work/other'),
    workspace: (id) => (id === 'agent-a' ? WS_A : id === 'agent-b' ? WS_B : undefined),
  })
  await scoped.tool('persona_remember').execute({ title: '老大爱打游戏', content: '下班常打游戏', path: 'people/laoda' }, AGENT_A)
  assert.equal(scoped.state().pages['people/laoda'].scope, 'global')
  assert.equal(scoped.state().pages['people/laoda'].workspace, null)

  const denied = await scoped.tool('persona_remember').execute({ title: '无上下文', content: 'x', path: 'notes/nowhere', scope: 'workspace' })
  assert.match(denied, /没有记/)
  assert.equal(scoped.state().pages['notes/nowhere'], undefined)

  await scoped.tool('persona_remember').execute({ title: '仓库结构', content: 'src/wire 是接线层', path: 'repo/layout', scope: 'workspace' }, AGENT_A)
  assert.deepEqual([scoped.state().pages['repo/layout'].scope, scoped.state().pages['repo/layout'].workspace], ['workspace', WS_A])
  // 同一 path 不点名 scope 的更新保留工作区范围
  await scoped.tool('persona_remember').execute({ path: 'repo/layout', content: 'src/wire 是接线层，src 是纯函数层' }, AGENT_A)
  assert.equal(scoped.state().pages['repo/layout'].scope, 'workspace')
  assert.equal(scoped.state().pages['repo/layout'].workspace, WS_A)
})

test('tools: persona_recall 默认只搜当前工作区 + 全局；scope=all/global/workspace 可切换', async () => {
  const scoped = rig({
    repo: (id) => (id === 'agent-a' ? 'D:/work/sdk' : 'D:/work/other'),
    workspace: (id) => (id === 'agent-a' ? WS_A : id === 'agent-b' ? WS_B : undefined),
  })
  const remember = scoped.tool('persona_remember')
  const recall = scoped.tool('persona_recall')
  await remember.execute({ title: '全局约定', content: '先给方案再动手', path: 'notes/way' }, AGENT_A)
  await remember.execute({ title: 'SDK 构建命令', content: 'npm run build:sdk', path: 'repo/build', scope: 'workspace' }, AGENT_A)
  await remember.execute({ title: '别的仓库命令', content: 'make other', path: 'repo/other', scope: 'workspace' }, AGENT_B)

  assert.match(await recall.execute({ query: 'build:sdk' }, AGENT_A), /npm run build:sdk/)
  assert.match(await recall.execute({ query: '先给方案' }, AGENT_A), /先给方案再动手/)
  // B 默认搜不到 A 的工作区记忆；全局仍然可见
  assert.match(await recall.execute({ query: 'build:sdk' }, AGENT_B), /没找到/)
  assert.match(await recall.execute({ query: 'build:sdk', scope: 'all' }, AGENT_B), /npm run build:sdk/)
  assert.match(await recall.execute({ query: '先给方案' }, AGENT_B), /先给方案再动手/)
  assert.match(await recall.execute({ query: 'make other', scope: 'global' }, AGENT_B), /没找到/)
  assert.match(await recall.execute({ query: '先给方案', scope: 'global' }, AGENT_B), /先给方案再动手/)
  assert.match(await recall.execute({ query: 'build:sdk', scope: 'workspace' }, AGENT_B), /没找到/)
  assert.match(await recall.execute({ query: '先给方案', scope: 'workspace' }, AGENT_B), /没找到/)
})

test('tools: persona_digest 拒绝跨范围；同一工作区的整理页继承范围', async () => {
  const scoped = rig({
    repo: () => 'D:/work/sdk',
    workspace: () => WS_A,
  })
  const remember = scoped.tool('persona_remember')
  const digest = scoped.tool('persona_digest')
  await remember.execute({ title: '全局一', content: 'g1', path: 'g/1' })
  await remember.execute({ title: '全局二', content: 'g2', path: 'g/2' })
  await remember.execute({ title: '工作一', content: 'w1', path: 'w/1', scope: 'workspace' }, AGENT_A)
  await remember.execute({ title: '工作二', content: 'w2', path: 'w/2', scope: 'workspace' }, AGENT_A)
  const mixed = await digest.execute({ paths: 'g/1,w/1', title: '混着压' }, AGENT_A)
  assert.match(mixed, /不在同一个范围/)
  assert.equal(scoped.events.filter((item) => item.kind === 'fold').length, 0)

  const ok = await digest.execute({ paths: 'w/1,w/2', title: '工作合集', tag: '工作' }, AGENT_A)
  assert.match(ok, /整理好了/)
  const foldPage = Object.values(scoped.state().pages).find((item) => item.kind === 'fold')
  assert.deepEqual([foldPage.scope, foldPage.workspace], ['workspace', WS_A])
  const gok = await digest.execute({ paths: 'g/1,g/2', title: '全局合集', tag: '全局' }, AGENT_A)
  assert.match(gok, /整理好了/)
  const gfold = Object.values(scoped.state().pages).find((item) => item.kind === 'fold' && item.scope === 'global')
  assert.ok(gfold)
})

test('host: normalizeRemote 把同一仓库的 https / ssh / 凭据写法归一；createProjectId 远端优先、失败回退本机路径', () => {
  assert.equal(normalizeRemote('https://user:pass@GitHub.com/Foo/Bar.git'), 'github.com/Foo/Bar')
  assert.equal(normalizeRemote('git@github.com:Foo/Bar.git'), 'github.com/Foo/Bar')
  assert.equal(normalizeRemote('ssh://git@github.com:22/Foo/Bar/'), 'github.com/Foo/Bar')
  assert.equal(normalizeRemote('https://github.com:8443/Foo/Bar.git'), 'github.com:8443/Foo/Bar')
  assert.equal(normalizeRemote('D:\\local\\repo'), undefined)
  assert.equal(normalizeRemote(''), undefined)

  const remotes = { 'D:/work/a': 'git@github.com:Foo/Bar.git', 'D:/work/b': 'https://github.com/Foo/Bar', 'D:/work/c': '' }
  const idOf = createProjectId('dev-1', { origin: (cwd) => remotes[cwd] ?? '' })
  assert.equal(idOf('D:/work/a'), idOf('D:/work/b'))
  assert.equal(idOf('D:/work/c'), idOf('D:/work/c/'))
  const otherMachine = createProjectId('dev-2', { origin: () => '' })
  assert.notEqual(idOf('D:/work/c'), otherMachine('D:/work/c'))
  assert.equal(idOf(''), undefined)
  assert.notEqual(idOf('D:/work/a'), legacyProjectId('D:/work/a'))
  idOf.clear()
  assert.equal(typeof idOf.clear, 'function')
})

test('worklog: 传工作区 id 带 8 位后缀，不传保持旧路径', () => {
  const time = new Date('2026-12-19T10:00:00+08:00').getTime()
  assert.equal(worklogPath('D:/01_Code/github/dsh-personality', time, WS_A), 'worklog/2026-12-19/dsh-personality-aaaaaaaa')
  assert.equal(worklogPath('D:/01_Code/github/dsh-personality', time), 'worklog/2026-12-19/dsh-personality')
})
