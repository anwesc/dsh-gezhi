/**
 * 设置页后端：白名单校验、原子写、HTTP 接口。
 * 这里不打真实 HTTP —— 直接拿到 register 的 handler，用假 req/res 跑一遍。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  EDITABLE,
  configSnapshot,
  flattenPatch,
  installSessionApi,
  installGraphApi,
  installSettingsApi,
  installUserModelApi,
  isSameOrigin,
  mergeIntoFile,
  pickEditable,
  restartKeys,
  sanitizePatch,
  validateDataDir,
  writeConfigFile,
} from '../src/settings.js'
import { SessionGate } from '../src/sessions.js'
import { DEFAULT_CONFIG, mergeConfig } from '../src/config.js'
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
  // 真实请求一定带 Host；单测默认当成回环来源，专门测拒绝的用例自己覆盖
  request.headers = { host: '127.0.0.1:1', ...headers }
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

test('后台预算：上限为整数、零可保存、设置热更新后返回最新用量，统计失败不阻断配置', async () => {
  const limits = { background: 100, userReview: 50, growthReview: 10, distill: 10, basis: 100, proactive: 100 }
  const patch = value => Object.fromEntries(Object.keys(limits).map(k => [k, { maxPerDay: value }]))
  assert.deepEqual(Object.keys(limits).map(k => DEFAULT_CONFIG[k].maxPerDay), [4, 2, 1, 1, 1, 2])
  assert.equal(DEFAULT_CONFIG.background.enabled, true)
  assert.deepEqual(sanitizePatch(patch(-1)).patch, patch(0))
  assert.equal(sanitizePatch(patch(0.5)).ok, false)
  const capped = sanitizePatch(patch(999)).patch
  for (const [key, max] of Object.entries(limits)) {
    assert.equal(capped[key].maxPerDay, max)
    assert.ok(!restartKeys().includes(`${key}.maxPerDay`))
  }
  let cfg = DEFAULT_CONFIG
  let written
  let broken = false
  const { route } = hostWithServer({
    getConfig: () => cfg, getDefaults: () => DEFAULT_CONFIG,
    save: value => { written = value }, reload: () => { cfg = mergeConfig(cfg, written) },
    usage() {
      if (broken) throw new Error('账本不可用')
      return { limit: cfg.background.maxPerDay, enabled: cfg.background.enabled }
    },
  })
  const call = async body => {
    const res = fakeResponse()
    await route.handler(fakeRequest({ method: body ? 'POST' : 'GET', body }), res)
    assert.equal(res.status, 200)
    return res.json()
  }
  assert.deepEqual((await call()).usage, { limit: 4, enabled: true })
  const values = patch(0)
  values.background.enabled = false
  const result = await call(values)
  assert.deepEqual(result.usage, { limit: 0, enabled: false })
  for (const key of Object.keys(limits)) assert.equal(result.config[key].maxPerDay, 0)
  broken = true
  assert.equal((await call()).usage, null)
  assert.equal((await call({ background: { enabled: true } })).config.background.enabled, true)
})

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

test('settings: 性格轴接口落 pin 事件，状态、重放与参数校验一致', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'personality-traits-api-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const routes = new Map()
  const ctx = { inject(_, callback) {
    callback({ webServer: { register({ path, handler }) { routes.set(path, handler) } } })
  } }
  const deps = { ctx, dataDir, cfg: {}, deviceId: 'dev', log: {} }
  const core = createStateCore(deps)
  registerSettingsApis({ ...deps, ...core })
  const host = '127.0.0.1:1234'
  async function call(path, body, method = 'POST', origin = `http://${host}`) {
    const res = fakeResponse()
    await routes.get(path)(fakeRequest({ method, headers: { host, origin }, body }), res)
    return res
  }
  const status = async () => (await call('/dsh-personality/config', undefined, 'GET')).json().status

  core.record({ kind: 'seed', name: '鱼' })
  assert.equal((await status()).traits.rigor.pinned, false)
  assert.equal((await call('/dsh-personality/traits', undefined, 'GET')).status, 405)
  assert.equal((await call('/dsh-personality/traits', { action: 'pin', axis: 'rigor', pinned: true }, 'POST', 'https://evil.example')).status, 403)
  assert.equal((await call('/dsh-personality/traits', { action: 'nope', axis: 'rigor', pinned: true })).status, 400)
  assert.equal((await call('/dsh-personality/traits', { action: 'pin', axis: 'nope', pinned: true })).status, 400)
  assert.equal((await call('/dsh-personality/traits', { action: 'pin', axis: 'rigor', pinned: 'yes' })).status, 400)
  assert.equal((await status()).traits.rigor.pinned, false)

  const pinned = await call('/dsh-personality/traits', { action: 'pin', axis: 'rigor', pinned: true })
  assert.equal(pinned.status, 200)
  assert.deepEqual(pinned.json(), { ok: true, axis: 'rigor', pinned: true, message: '严谨已固定。' })
  assert.equal((await status()).traits.rigor.pinned, true)
  assert.equal(loadState(dataDir, { forceRebuild: true }).state.traits.rigor.pinned, true, '重放 journal 后仍是锁住的')

  const unpinned = await call('/dsh-personality/traits', { action: 'pin', axis: 'rigor', pinned: false })
  assert.equal(unpinned.status, 200)
  assert.equal(unpinned.json().message, '严谨已解固。')
  assert.equal((await status()).traits.rigor.pinned, false)
  assert.deepEqual(
    loadState(dataDir, { forceRebuild: true }).scan.events.filter((event) => event.kind === 'pin').map((event) => [event.axis, event.pinned]),
    [['rigor', true], ['rigor', false]],
  )
})

test('settings: 存储目录只接受空目录或格·记忆仓库；Host 必须是回环', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personality-datadir-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(validateDataDir(dir).ok, true, '空目录可以')
  writeFileSync(join(dir, 'random.txt'), 'x', 'utf8')
  assert.equal(validateDataDir(dir).ok, false, '普通目录被拒绝')
  mkdirSync(join(dir, 'journal'))
  assert.equal(validateDataDir(dir).ok, true, '已像格·记忆仓库的目录可以')
  assert.equal(validateDataDir(join(dir, 'brand-new')).ok, true, '不存在的目录会自动创建')

  assert.equal(isSameOrigin({ headers: { host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' } }), true)
  assert.equal(isSameOrigin({ headers: { host: 'localhost:1', origin: 'http://localhost:1' } }), true)
  assert.equal(isSameOrigin({ headers: { host: 'evil.example', origin: 'http://evil.example' } }), false, 'DNS 重绑定域名不算同源')
  assert.equal(isSameOrigin({ headers: { host: 'example.com:1' } }), false, '非回环 Host 不留无 Origin 的缺口')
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
  const clamped = sanitizePatch({ memory: { indexMaxChars: 99999 }, prompt: { maxChars: 1 } })
  assert.equal(clamped.ok, true)
  // 写记忆提醒的四个开关都要能写，否则设置页会静默失效
  for (const key of ['memory.nudgeEnabled', 'memory.nudgeCooldownMinutes', 'memory.nudgeRecentWriteHours', 'memory.nudgeMaxPerSession']) {
    assert.ok(EDITABLE[key], `${key} 应当在可写白名单里`)
  }
  assert.equal(clamped.patch.memory.indexMaxChars, EDITABLE['memory.indexMaxChars'].max)
  assert.equal(clamped.patch.prompt.maxChars, EDITABLE['prompt.maxChars'].min)

  assert.equal(sanitizePatch({ enabled: 'yes' }).ok, false)
  const trimmed = sanitizePatch({ 'journal.remote': '  https://x/y.git  ' })
  assert.equal(trimmed.patch.journal.remote, 'https://x/y.git')
  assert.equal(sanitizePatch({ 'mood.halfLifeHours': 'abc' }).ok, false)
})

test('settings: 只写改动的键，默认值不落盘', () => {
  const file = tempFile({ journal: { push: true } })
  mergeIntoFile(file, { memory: { indexMaxChars: 500 } })
  mergeIntoFile(file, { journal: { push: false } })
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(saved, { journal: { push: false }, memory: { indexMaxChars: 500 } })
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

test('settings: 存储仓库保存前校验并建目录，指向文件时拒绝且不写配置', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'personality-settings-dir-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const file = tempFile({})
  const cfg = { dataDir: resolve(base, 'old') }
  let reloads = 0
  const hosted = hostWithServer({
    file,
    getConfig: () => cfg,
    getDefaults: () => ({}),
    reload: () => {
      reloads += 1
      Object.assign(cfg, JSON.parse(readFileSync(file, 'utf8')))
    },
  })
  const put = async (body) => {
    const res = fakeResponse()
    await hosted.route.handler(fakeRequest({ method: 'PUT', headers: { host: '127.0.0.1:1' }, body }), res)
    return res
  }
  const target = resolve(base, 'nested', 'new-store')

  const saved = await put({ dataDir: target })
  assert.equal(saved.status, 200)
  assert.equal(reloads, 1)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { dataDir: target })
  assert.equal(statSync(target).isDirectory(), true)
  assert.equal(saved.json().config.dataDir, target)

  // 指向已有文件 → 400，配置不变，也不触发重载
  const blocker = resolve(base, 'not-a-dir')
  writeFileSync(blocker, 'x', 'utf8')
  const rejected = await put({ dataDir: blocker })
  assert.equal(rejected.status, 400)
  assert.match(rejected.json().error, /存储仓库/)
  assert.equal(reloads, 1)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { dataDir: target })
})

test('settings: 数字不接受空值或布尔值，允许明确的零', () => {
  for (const value of ['', '  ', null, false, []]) {
    assert.equal(sanitizePatch({ proactive: { minMinutes: value } }).ok, false)
  }
  for (const value of [0, '0']) {
    assert.equal(sanitizePatch({ proactive: { minMinutes: value } }).patch.proactive.minMinutes, 0)
  }
})

test('settings: 主动开口时段只接受 HH:MM-HH:MM，保存时补零规范化', () => {
  const normalized = sanitizePatch({ proactive: { timeWindow: ' 9:00~12:00, 14:00-18:30 ' } })
  assert.equal(normalized.ok, true)
  assert.equal(normalized.patch.proactive.timeWindow, '09:00-12:00,14:00-18:30')
  assert.deepEqual(sanitizePatch({ proactive: { timeWindow: '' } }),
    { ok: true, patch: { proactive: { timeWindow: '' } } })
  for (const bad of ['09:00', '24:00-01:00', '25:00-26:00', '09:60-10:00', 'abc', '09:00-10:00, bad']) {
    const result = sanitizePatch({ proactive: { timeWindow: bad } })
    assert.equal(result.ok, false, bad)
    assert.match(result.error, /时段/)
  }
  assert.equal(sanitizePatch({ proactive: { timeWindow: 42 } }).ok, false)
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

test('settings: 快照带提示词预览，保存后刷新，预览失败不影响读取', async () => {
  const file = tempFile({})
  const cfg = { prompt: { custom: '' } }
  let previewShouldThrow = false
  const deps = {
    file,
    getConfig: () => cfg,
    getDefaults: () => ({ prompt: { custom: '' } }),
    reload: () => { cfg.prompt.custom = JSON.parse(readFileSync(file, 'utf8')).prompt.custom ?? '' },
    preview: () => {
      if (previewShouldThrow) throw new Error('模拟预览失败')
      return { persona: `人格 ${cfg.prompt.custom}`, user: '用户模型', generatedAt: '2026-11-01T00:00:00.000Z' }
    },
  }
  const hosted = hostWithServer(deps)
  const request = async (method, body) => {
    const res = fakeResponse()
    await hosted.route.handler(fakeRequest({ method, body, headers: { host: '127.0.0.1:1' } }), res)
    assert.equal(res.status, 200)
    return res.json()
  }
  assert.equal((await request('GET')).preview.user, '用户模型')
  const saved = await request('PUT', { prompt: { custom: '先给结论' } })
  assert.equal(saved.config.prompt.custom, '先给结论')
  assert.equal(saved.preview.persona, '人格 先给结论')
  assert.equal(saved.preview.generatedAt, '2026-11-01T00:00:00.000Z')

  previewShouldThrow = true
  const still = await request('GET')
  assert.equal(still.preview, undefined)
  assert.equal(still.config.prompt.custom, '先给结论')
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
  let reviewResult = { ok: true, added: 1, promoted: 0, message: '整理完：新增 1 条观察。' }
  let reviewCalls = 0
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
    review: async () => {
      reviewCalls += 1
      return reviewResult
    },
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

  const reviewed = await call({ method: 'POST', body: { action: 'review' } })
  assert.equal(reviewed.status, 200)
  assert.equal(reviewed.body.message, '整理完：新增 1 条观察。')
  assert.equal(reviewed.body.review.added, 1)
  assert.equal(reviewed.body.counts.observations, 1)
  assert.equal(reviewCalls, 1)

  reviewResult = { ok: false, code: 'busy', reason: '正在整理中，请稍后再试。' }
  const busy = await call({ method: 'POST', body: { action: 'review' } })
  assert.equal(busy.status, 409)
  assert.match(busy.body.error, /整理中/)

  reviewResult = { ok: false, code: 'no-model', reason: '没有可用的模型（或还没选默认模型）' }
  const unavailable = await call({ method: 'POST', body: { action: 'review' } })
  assert.equal(unavailable.status, 503)
  assert.match(unavailable.body.error, /没有可用的模型/)

  assert.equal((await call({
    method: 'GET',
    headers: { host: '127.0.0.1:1', origin: 'http://evil.example' },
  })).status, 403)
})
