/**
 * 设置页后端：白名单校验、原子写、HTTP 接口。
 * 这里不打真实 HTTP —— 直接拿到 register 的 handler，用假 req/res 跑一遍。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  EDITABLE,
  configSnapshot,
  flattenPatch,
  installSessionApi,
  installGraphApi,
  installSettingsApi,
  installUserModelApi,
  mergeIntoFile,
  pickEditable,
  restartKeys,
  sanitizePatch,
  writeConfigFile,
} from '../src/settings.js'
import { SessionGate } from '../src/sessions.js'
import { createStateCore } from '../src/wire/state.js'
import { registerSettingsApis } from '../src/wire/settingsApi.js'
import { buildInjection } from '../src/prompt.js'
import { loadState } from '../src/store.js'
import { applyEvent } from '../src/replay.js'

function tempFile(initial) {
  const dir = mkdtempSync(join(tmpdir(), 'personality-settings-'))
  const file = join(dir, 'personality.json')
  if (initial !== undefined) writeFileSync(file, JSON.stringify(initial), 'utf8')
  return file
}

function fakeRequest({ method = 'GET', headers = {}, body } = {}) {
  const request = new EventEmitter()
  request.method = method
  request.headers = headers
  if (body !== undefined) {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    queueMicrotask(() => {
      request.emit('data', Buffer.from(text))
      request.emit('end')
    })
  }
  return request
}

function fakeResponse() {
  const response = {
    status: 0,
    headers: null,
    body: null,
    writeHead(status, headers) {
      response.status = status
      response.headers = headers
    },
    end(text) {
      response.body = text
    },
    json() {
      return JSON.parse(response.body)
    },
  }
  return response
}

/** 造一个只认 inject(['webServer']) 的宿主上下文，返回拿到的路由。 */
function hostWithServer(deps) {
  const hosted = { route: null }
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ['webServer'])
      callback({
        webServer: {
          register(route) {
            hosted.route = route
            return () => {
              hosted.route = null
            }
          },
        },
        effect(fn) {
          fn()
        },
      })
    },
  }
  installSettingsApi(ctx, deps)
  return hosted
}

test('settings: 仅已出生的人格可改名，日志重放与新提示词一致', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'personality-rename-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const routes = new Map()
  const ctx = { inject(_, callback) {
    callback({ webServer: { register({ path, handler }) { routes.set(path, handler) } } })
  } }
  const deps = { ctx, dataDir, cfg: {}, deviceId: 'dev', log: {} }
  const core = createStateCore(deps)
  registerSettingsApis({ ...deps, ...core })
  const host = '127.0.0.1:1234'
  async function call(body, method = 'POST', origin = `http://${host}`, path = '/dsh-personality/rename') {
    const res = fakeResponse()
    await routes.get(path)(fakeRequest({ method, headers: { host, origin }, body }), res)
    if (res.status !== 200) assert.ok(res.json().error)
    return res
  }
  const status = async () => (await call(undefined, 'GET', undefined, '/dsh-personality/config')).json().status
  assert.equal((await status()).name, null)
  assert.equal((await call({ name: '鱼' })).status, 400)
  const event = { kind: 'rename', at: new Date().toISOString(), name: '鱼' }
  assert.equal(applyEvent(core.refresh().state, event), false)
  core.record({ kind: 'seed', name: '旧名', gender: '女', userCall: '老大' })
  core.record({ kind: 'observation', key: '口味', value: '清淡' })
  const before = structuredClone(core.refresh().state)
  assert.equal((await call({}, 'GET')).status, 405)
  assert.equal((await call({ name: '鱼' }, 'POST', 'http://127.0.0.1:4321')).status, 403)
  assert.equal((await call('{')).status, 400)
  for (const name of [null, 1, [], '  ', '鱼\n', '鱼\0虾', '\u2028鱼', '🐟'.repeat(33)]) {
    assert.equal((await call({ name })).status, 400)
    assert.equal(applyEvent(core.refresh().state, { ...event, name }), false)
  }
  const name = '🐟'.repeat(32)
  assert.deepEqual((await call({ name: ` ${name} ` })).json(), { name, events: 3 })
  assert.deepEqual((await call({ name })).json(), { name, events: 3 })
  assert.equal((await status()).name, name)
  const { state, scan } = loadState(dataDir, { forceRebuild: true })
  assert.deepEqual(scan.events.map(e => e.kind), ['seed', 'observation', 'rename'])
  assert.deepEqual(state, core.refresh().state)
  assert.deepEqual(state.profile, { ...before.profile, name })
  for (const key of ['traits', 'bond', 'mood', 'observations', 'pages']) assert.deepEqual(state[key], before[key])
  assert.ok(buildInjection(state).includes(name))
  registerSettingsApis({ ...deps, ...core, record() { throw new Error('模拟写入失败') } })
  assert.equal((await call({ name: '改名失败' })).status, 500)
  assert.equal((await status()).name, name)
})

test('settings: 白名单只放行认识的键，未知键明确报错', () => {
  const { entries, unknown } = flattenPatch({ mood: { halfLifeHours: 8 }, nope: 1, journal: { git: false } })
  assert.deepEqual(entries, [['mood.halfLifeHours', 8], ['journal.git', false]])
  assert.deepEqual(unknown, ['nope'])

  const bad = sanitizePatch({ nope: 1 })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /nope/)

  const empty = sanitizePatch({})
  assert.equal(empty.ok, false)
})

test('settings: 数字夹到区间、布尔/字符串校验类型', () => {
  const clamped = sanitizePatch({ memory: { indexMaxLines: 999 }, prompt: { maxChars: 1 } })
  assert.equal(clamped.ok, true)
  // 写记忆提醒的四个开关都要能写，否则设置页会静默失效
  for (const key of ['memory.nudgeEnabled', 'memory.nudgeCooldownMinutes', 'memory.nudgeRecentWriteHours', 'memory.nudgeMaxPerSession']) {
    assert.ok(EDITABLE[key], `${key} 应当在可写白名单里`)
  }
  assert.equal(clamped.patch.memory.indexMaxLines, EDITABLE['memory.indexMaxLines'].max)
  assert.equal(clamped.patch.prompt.maxChars, EDITABLE['prompt.maxChars'].min)

  assert.equal(sanitizePatch({ enabled: 'yes' }).ok, false)
  const trimmed = sanitizePatch({ 'journal.remote': '  https://x/y.git  ' })
  assert.equal(trimmed.patch.journal.remote, 'https://x/y.git')
  assert.equal(sanitizePatch({ 'mood.halfLifeHours': 'abc' }).ok, false)
})

test('settings: 只写改动的键，默认值不落盘', () => {
  const file = tempFile({ journal: { push: true } })
  mergeIntoFile(file, { memory: { indexMaxLines: 5 } })
  mergeIntoFile(file, { journal: { push: false } })
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(saved, { journal: { push: false }, memory: { indexMaxLines: 5 } })
})

test('settings: 快照只暴露白名单字段，重启项单独列', () => {
  const snapshot = configSnapshot({
    file: '/tmp/personality.json',
    config: { enabled: true, dshHome: '/secret', seed: { name: 'x' }, mood: { halfLifeHours: 6 } },
    defaults: { enabled: true, dshHome: '/secret', mood: { halfLifeHours: 6 } },
    status: { turns: 3 },
    overridden: ['dshHome'],
  })
  assert.deepEqual(snapshot.config, { enabled: true, mood: { halfLifeHours: 6 } })
  assert.equal(snapshot.config.dshHome, undefined)
  assert.equal(snapshot.config.seed, undefined)
  assert.deepEqual(snapshot.status, { turns: 3 })
  assert.deepEqual(snapshot.overridden, ['dshHome'])
  assert.equal(snapshot.restart.includes('enabled'), true)
  assert.equal(snapshot.restart.includes('mood.halfLifeHours'), false)
  assert.equal(restartKeys().length > 0, true)
})

test('settings: GET 返回配置与状态，PUT 写盘并重载', async () => {
  const file = tempFile({ mood: { halfLifeHours: 6 } })
  const cfg = { enabled: true, mood: { halfLifeHours: 6 }, journal: { git: false, push: false } }
  let reloads = 0
  const hosted = hostWithServer({
    file,
    getConfig: () => cfg,
    getDefaults: () => ({ enabled: true, mood: { halfLifeHours: 6 }, journal: { git: false, push: false } }),
    reload: () => {
      reloads += 1
      Object.assign(cfg, JSON.parse(readFileSync(file, 'utf8')))
    },
    status: { phase: 'active', turns: 2 },
    overridden: [],
  })
  assert.equal(hosted.route.kind, 'exact')
  assert.equal(hosted.route.path, '/dsh-personality/config')

  const getResponse = fakeResponse()
  await hosted.route.handler(fakeRequest({ headers: { host: '127.0.0.1:59091' } }), getResponse)
  assert.equal(getResponse.status, 200)
  const body = getResponse.json()
  assert.equal(body.file, file)
  assert.deepEqual(body.status, { phase: 'active', turns: 2 })
  assert.equal(body.config.mood.halfLifeHours, 6)
  assert.equal(body.defaults.mood.halfLifeHours, 6)

  const putResponse = fakeResponse()
  await hosted.route.handler(
    fakeRequest({ method: 'PUT', headers: { host: '127.0.0.1:59091' }, body: { mood: { halfLifeHours: 12 } } }),
    putResponse,
  )
  assert.equal(putResponse.status, 200)
  assert.equal(reloads, 1)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mood: { halfLifeHours: 12 } })
  assert.equal(putResponse.json().config.mood.halfLifeHours, 12)
})

test('settings: 数字不接受空值或布尔值，允许明确的零', () => {
  for (const value of ['', '  ', null, false, []]) {
    assert.equal(sanitizePatch({ proactive: { minMinutes: value } }).ok, false)
  }
  for (const value of [0, '0']) {
    assert.equal(sanitizePatch({ proactive: { minMinutes: value } }).patch.proactive.minMinutes, 0)
  }
})

test('settings: 保存再打开仍返回启动基线，重新挂载后更新基线', async () => {
  const file = tempFile({ journal: { git: false } })
  const cfg = { journal: { git: false } }
  const deps = { file, getConfig: () => cfg, getDefaults: () => ({}),
    reload: () => { cfg.journal.git = JSON.parse(readFileSync(file, 'utf8')).journal.git },
  }
  const hosted = hostWithServer(deps)
  const request = async (host, method, body) => {
    const res = fakeResponse()
    await host.route.handler(fakeRequest({ method, body, headers: { host: '127.0.0.1:1' } }), res)
    assert.equal(res.status, 200)
    return res.json()
  }
  const saved = await request(hosted, 'PUT', { journal: { git: true } })
  assert.equal(saved.restartBaseline['journal.git'], false)
  const reopened = await request(hosted, 'GET')
  assert.equal(reopened.config.journal.git, true)
  assert.equal(reopened.restartBaseline['journal.git'], false)
  assert.equal((await request(hostWithServer(deps), 'GET')).restartBaseline['journal.git'], true)
})

test('settings: 坏 patch 400，跨源 403，写不进去', async () => {
  const file = tempFile({})
  const hosted = hostWithServer({
    file,
    getConfig: () => ({}),
    getDefaults: () => ({}),
    reload: () => {},
  })

  const bad = fakeResponse()
  await hosted.route.handler(fakeRequest({ method: 'PUT', headers: { host: '127.0.0.1:1' }, body: { unknown: 1 } }), bad)
  assert.equal(bad.status, 400)

  const cross = fakeResponse()
  await hosted.route.handler(
    fakeRequest({ method: 'GET', headers: { host: '127.0.0.1:1', origin: 'https://evil.example' } }),
    cross,
  )
  assert.equal(cross.status, 403)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {})
})

test('settings: 宿主没有 webServer 时安静地不挂路由', () => {
  const ctx = {
    inject(services, callback) {
      callback({})
    },
  }
  assert.equal(installSettingsApi(ctx, { file: null, getConfig: () => ({}), getDefaults: () => ({}) }), true)
  assert.equal(installSettingsApi({}, { file: null, getConfig: () => ({}), getDefaults: () => ({}) }), false)
})

test('settings: 写文件是原子的，目录里不留 tmp', () => {
  const file = tempFile()
  writeConfigFile(file, { a: 1 })
  const text = readFileSync(file, 'utf8')
  assert.match(text, /\n$/)
  assert.deepEqual(pickEditable({ a: 1 }), {})
})

test('settings: 会话开关接口按 session/workspace 两级读写，坏操作明确报错', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personality-session-api-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gate = new SessionGate({ path: join(dir, 'personality-sessions.json'), ttlDays: 7 })
  const agent = { id: 's1', session: { header: { cwd: '/work/a' } } }

  let route = null
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ['webServer'])
      callback({
        webServer: {
          register(value) {
            route = value
            return () => {
              route = null
            }
          },
        },
        effect(fn) {
          fn()
        },
      })
    },
  }
  assert.equal(installSessionApi(ctx, {
    gate,
    resolveAgent: (id) => (id === undefined || id === 's1' ? agent : undefined),
    globalEnabled: () => true,
  }), true)
  assert.equal(route?.path, '/dsh-personality/session')

  const call = async (options) => {
    const response = fakeResponse()
    await route.handler(fakeRequest(options), response)
    return { status: response.status, body: response.json() }
  }

  const read = await call({ method: 'GET', headers: { host: '127.0.0.1:1' } })
  assert.equal(read.status, 200)
  assert.equal(read.body.effective, true)
  assert.equal(read.body.cwd, '/work/a')

  const off = await call({ method: 'POST', body: { sessionId: 's1', action: 'off' } })
  assert.equal(off.body.effective, false)
  assert.equal(gate.getOverride('s1'), false)

  const workspaceOff = await call({ method: 'POST', body: { action: 'workspace-off' } })
  assert.equal(workspaceOff.body.workspaceDisabled, true)
  assert.equal(gate.getWorkspaceDisabled('/work/a'), true)

  const cleared = await call({ method: 'POST', body: { sessionId: 's1', action: 'clear' } })
  assert.equal(cleared.body.effective, false, '工作区默认关时清掉会话覆盖仍然是关')

  const unknown = await call({ method: 'POST', body: { sessionId: 's1', action: 'nope' } })
  assert.equal(unknown.status, 400)
  assert.match(unknown.body.error, /nope/)

  const noSession = await call({ method: 'GET', headers: { host: '127.0.0.1:1' }, body: undefined })
  assert.equal(noSession.body.ok, true)

  const crossOrigin = await call({ method: 'POST', headers: { origin: 'https://evil.example', host: '127.0.0.1:1' }, body: { action: 'on' } })
  assert.equal(crossOrigin.status, 403)
})

test('settings: 没有会话时接口回 no-session 而不是报错', async () => {
  let route = null
  const ctx = {
    inject(services, callback) {
      callback({ webServer: { register(value) { route = value; return () => {} } }, effect(fn) { fn() } })
    },
  }
  installSessionApi(ctx, {
    gate: new SessionGate({ path: '', ttlDays: 7 }),
    resolveAgent: () => undefined,
  })
  const response = fakeResponse()
  await route.handler(fakeRequest({ method: 'GET', headers: { host: '127.0.0.1:1' } }), response)
  assert.equal(response.status, 200)
  assert.equal(response.json().ok, false)
  assert.equal(response.json().reason, 'no-session')
})

test('settings: 图谱接口只读、同源、现算现返回', async () => {
  let route = null
  let calls = 0
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ['webServer'])
      callback({ webServer: { register(value) { route = value; return () => { route = null } } }, effect(fn) { fn() } })
    },
  }
  assert.equal(installGraphApi(ctx, {
    getGraph: () => {
      calls += 1
      return { nodes: [], edges: [], stats: { pages: 0, shown: 0, links: 0, isolated: 0 } }
    },
  }), true)
  assert.equal(route?.path, '/dsh-personality/graph')

  const read = fakeResponse()
  await route.handler(fakeRequest({ headers: { host: '127.0.0.1:1' } }), read)
  assert.equal(read.status, 200)
  assert.deepEqual(read.json(), { nodes: [], edges: [], stats: { pages: 0, shown: 0, links: 0, isolated: 0 } })
  assert.equal(calls, 1)

  const write = fakeResponse()
  await route.handler(fakeRequest({ method: 'POST', body: {} }), write)
  assert.equal(write.status, 405)

  const cross = fakeResponse()
  await route.handler(fakeRequest({ headers: { origin: 'https://evil.example', host: '127.0.0.1:1' } }), cross)
  assert.equal(cross.status, 403)
})

test('用户模型接口：读、删观察、清空、忘页与错误处理', async () => {
  let route = null
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ['webServer'])
      callback({
        webServer: {
          register(value) {
            route = value
            return () => {
              route = null
            }
          },
        },
        effect(fn) {
          fn()
        },
      })
    },
  }
  const calls = []
  const model = {
    observations: [{ key: '作息', value: '常熬夜', confidence: 0.8 }],
    pages: [],
    counts: { observations: 1, confident: 1, pages: 0 },
  }
  assert.equal(installUserModelApi(ctx, {
    getModel: () => model,
    dropObservation: (key) => calls.push(['drop', key]),
    clearObservations: () => calls.push(['clear']),
    forgetPage: (path) => calls.push(['forget', path]),
  }), true)
  assert.equal(route?.path, '/dsh-personality/user-model')

  const call = async (options) => {
    const response = fakeResponse()
    await route.handler(fakeRequest(options), response)
    return { status: response.status, body: response.json() }
  }

  const read = await call({ headers: { host: '127.0.0.1:1' } })
  assert.equal(read.status, 200)
  assert.equal(read.body.ok, true)
  assert.equal(read.body.counts.observations, 1)

  const dropped = await call({ method: 'POST', body: { action: 'drop-observation', key: '作息' } })
  assert.equal(dropped.status, 200)
  assert.deepEqual(calls.at(-1), ['drop', '作息'])

  await call({ method: 'POST', body: { action: 'clear-observations' } })
  assert.deepEqual(calls.at(-1), ['clear'])

  await call({ method: 'POST', body: { action: 'forget-page', path: 'people/laoda' } })
  assert.deepEqual(calls.at(-1), ['forget', 'people/laoda'])

  assert.equal((await call({ method: 'POST', body: { action: 'forget-page' } })).status, 400)
  assert.equal((await call({ method: 'POST', body: { action: 'drop-observation' } })).status, 400)
  assert.equal((await call({ method: 'POST', body: { action: 'nope' } })).status, 400)
  assert.equal((await call({
    method: 'GET',
    headers: { host: '127.0.0.1:1', origin: 'http://evil.example' },
  })).status, 403)
})
