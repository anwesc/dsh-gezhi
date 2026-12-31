/**
 * 心情重放：affect 事件之间的惰性衰减必须跟 mood.halfLifeHours 走，
 * 且 state.json 缓存、增量记录、设置页保存都不能把旧半衰期的结果留下来。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadConfig } from '../src/config.js'
import { appendEvent, makeEvent } from '../src/journal.js'
import { fold } from '../src/replay.js'
import { loadState, saveState } from '../src/store.js'
import { registerSettingsApis } from '../src/wire/settingsApi.js'
import { createStateCore } from '../src/wire/state.js'

const at = (iso) => new Date(iso)
const T0 = '2026-11-01T10:00:00+08:00'
const T1 = '2026-11-01T10:01:00+08:00'
const T2 = '2026-11-01T16:01:00+08:00'
const T3 = '2026-11-01T22:01:00+08:00'

/** 先推低愉悦，再隔 6 小时用零信号事件观察衰减回来多少。 */
function moodEvents() {
  return [
    makeEvent('seed', 'dev-a', { name: '阿鱼' }, at(T0)),
    makeEvent('affect', 'dev-a', { signal: { v: -1, e: 0, t: 0 }, role: 'user' }, at(T1)),
    makeEvent('affect', 'dev-a', { signal: { v: 0, e: 0, t: 0 }, role: 'user' }, at(T2)),
  ]
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'persona-mood-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('replay: affect 之间的衰减按 halfLifeHours，默认仍是 6 小时', () => {
  const events = moodEvents()
  const defaultFold = fold(events).state
  const six = fold(events, { halfLifeHours: 6 }).state
  const twelve = fold(events, { halfLifeHours: 12 }).state
  const day = fold(events, { halfLifeHours: 24 }).state

  assert.deepEqual(defaultFold.mood, six.mood)
  assert.ok(Math.abs(defaultFold.mood.v - 0.45) < 1e-12, `6h: ${defaultFold.mood.v}`)
  assert.ok(Math.abs(twelve.mood.v - 0.4292893218813453) < 1e-12, `12h: ${twelve.mood.v}`)
  assert.ok(Math.abs(day.mood.v - 0.4159103584746286) < 1e-12, `24h: ${day.mood.v}`)
  assert.ok(day.mood.v < six.mood.v, '半衰期越长，越靠近上一刻的低愉悦，而不是基线')
  assert.equal(day.stats.userTurns, 2)

  // 非法/缺失的配置值回落到默认 6h，而不是把半衰期算成 0。
  assert.deepEqual(fold(events, { halfLifeHours: 0 }).state.mood, six.mood)
  assert.deepEqual(fold(events, { halfLifeHours: null }).state.mood, six.mood)
})

test('store: state.json 缓存记住半衰期，换了值就重建', (t) => {
  const dir = tempDir(t)
  for (const event of moodEvents()) appendEvent(dir, 'dev-a', event)

  const first = loadState(dir)
  assert.equal(first.rebuilt, true)
  saveState(dir, first.state, first.scan)
  assert.equal(loadState(dir).cached, true)
  assert.equal(loadState(dir, { halfLifeHours: 6 }).cached, true)

  const slow = loadState(dir, { halfLifeHours: 24 })
  assert.equal(slow.rebuilt, true)
  assert.deepEqual(slow.state, fold(slow.scan.events, { halfLifeHours: 24 }).state)

  saveState(dir, slow.state, slow.scan, { halfLifeHours: 24 })
  assert.equal(loadState(dir, { halfLifeHours: 24 }).cached, true)
  assert.equal(loadState(dir).rebuilt, true, '默认 6h 不能复用 24h 折叠出的缓存')
})

test('state core: cfg 的半衰期变了，refresh 重建且后续增量记录也用新值', (t) => {
  const dir = tempDir(t)
  const cfg = { mood: { halfLifeHours: 6, debounceMs: 1000 } }
  const core = createStateCore({ cfg, dataDir: dir, deviceId: 'dev-a', log: {} })

  core.record({ kind: 'seed', name: '阿鱼', when: at(T0) })
  core.record({ kind: 'affect', signal: { v: -1, e: 0, t: 0 }, role: 'user', when: at(T1) })
  core.record({ kind: 'affect', signal: { v: 0, e: 0, t: 0 }, role: 'user', when: at(T2) })
  const fast = structuredClone(core.refresh().state)
  assert.ok(Math.abs(fast.mood.v - 0.45) < 1e-12, `6h: ${fast.mood.v}`)

  cfg.mood.halfLifeHours = 24
  const slow = core.refresh()
  assert.deepEqual(slow.state, fold(slow.scan.events, { halfLifeHours: 24 }).state)
  assert.ok(slow.state.mood.v < fast.mood.v, 'refresh 应按 24h 重放，而不是继续用 6h 的旧状态')
  const slowMood = structuredClone(slow.state.mood)

  // 配置热改后直接 record（有序路径只 applyEvent 一条）也必须与全量重放一致。
  core.record({ kind: 'affect', signal: { v: 0, e: 0, t: 0 }, role: 'user', when: at(T3) })
  const after = core.getCurrent()
  assert.deepEqual(after.state, fold(after.scan.events, { halfLifeHours: 24 }).state)
  assert.ok(after.state.mood.v < 0.45, `24h 再衰减 6h 后仍低于 0.45：${after.state.mood.v}`)
  assert.ok(after.state.mood.v > slowMood.v, '再经过 6h 应朝基线回升一些')
})

test('settings: 保存 mood.halfLifeHours 后立即按新值重放，status 返回新心情', async (t) => {
  const oldDirEnv = process.env.DSH_PERSONALITY_DIR
  const oldConfigEnv = process.env.DSH_PERSONALITY_CONFIG
  delete process.env.DSH_PERSONALITY_DIR
  delete process.env.DSH_PERSONALITY_CONFIG
  t.after(() => {
    if (oldDirEnv === undefined) delete process.env.DSH_PERSONALITY_DIR
    else process.env.DSH_PERSONALITY_DIR = oldDirEnv
    if (oldConfigEnv === undefined) delete process.env.DSH_PERSONALITY_CONFIG
    else process.env.DSH_PERSONALITY_CONFIG = oldConfigEnv
  })

  const home = tempDir(t)
  const dataDir = join(home, 'store')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(home, 'personality.json'), JSON.stringify({ dataDir, deviceId: 'dev-a' }), 'utf8')
  const inlineConfig = { dshHome: home }
  const cfg = loadConfig(inlineConfig, {})
  const log = { info() {}, warn() {} }
  const routes = new Map()
  const ctx = {
    inject(_services, callback) {
      callback({
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        effect(fn) {
          fn()
        },
      })
    },
  }
  const core = createStateCore({ cfg, dataDir, deviceId: 'dev-a', log })
  registerSettingsApis({
    ctx, cfg, inlineConfig, getCurrent: core.getCurrent, deviceId: 'dev-a', dataDir,
    sessionGate: null, findAgent: () => undefined, refresh: core.refresh, record: core.record, log,
  })

  // 用靠近现在的时间，设置页 status 会再按 now 做一次衰减，不能用几个月前的时间。
  const t2 = new Date(Date.now() - 60_000)
  const t1 = new Date(t2.getTime() - 6 * 3600 * 1000)
  const t0 = new Date(t1.getTime() - 60_000)
  core.record({ kind: 'seed', name: '阿鱼', when: t0 })
  core.record({ kind: 'affect', signal: { v: -1, e: 0, t: 0 }, role: 'user', when: t1 })
  core.record({ kind: 'affect', signal: { v: 0, e: 0, t: 0 }, role: 'user', when: t2 })
  assert.ok(Math.abs(core.getCurrent().state.mood.v - 0.45) < 1e-12)

  const request = new EventEmitter()
  request.method = 'PUT'
  request.headers = { host: '127.0.0.1:1' }
  queueMicrotask(() => {
    request.emit('data', Buffer.from(JSON.stringify({ mood: { halfLifeHours: 24 } })))
    request.emit('end')
  })
  const response = {
    status: 0,
    body: '',
    writeHead(status) { response.status = status },
    end(text) { response.body = text },
  }
  await routes.get('/dsh-personality/config').handler(request, response)

  assert.equal(response.status, 200, response.body)
  const payload = JSON.parse(response.body)
  assert.equal(payload.config.mood.halfLifeHours, 24)
  assert.ok(payload.status.mood.v < 0.45 && payload.status.mood.v > 0.41,
    `保存后 status 应反映 24h 重放结果：${payload.status.mood.v}`)
  assert.equal(payload.status.traits.warmth.v, 0.5)
  assert.equal(payload.status.traits.warmth.n, 0)
  assert.equal(payload.status.traits.warmth.pinned, false)
})
