import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bootstrapData } from '../src/wire/bootstrap.js'
import { createPersistence } from '../src/wire/persist.js'
import { createStateCore } from '../src/wire/state.js'
import { ensureDirs } from '../src/store.js'

const GIT_AVAILABLE = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0
const SKIP = GIT_AVAILABLE ? false : '当前环境没有可用的 git'

test('bootstrap: 没有 git 时只提示一次，gitReady=false，记录照常', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'persona-nogit-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const emptyPath = join(base, 'empty-path')
  mkdirSync(emptyPath)
  const oldPath = process.env.PATH
  const info = []
  const warn = []
  let result
  process.env.PATH = emptyPath
  try {
    result = bootstrapData(
      { dataDir: join(base, 'store'), dshHome: join(base, 'dsh'), deviceId: 'test-device', journal: { git: true, remote: '' } },
      { info: (message) => info.push(message), warn: (message) => warn.push(message) },
    )
  } finally {
    process.env.PATH = oldPath
  }
  assert.equal(result.gitReady, false)
  assert.deepEqual(warn, [])
  assert.equal(info.filter((message) => message.includes('git')).length, 1)
  assert.match(info.find((message) => message.includes('git')), /跳过提交与同步/)
  assert.equal(existsSync(join(result.dataDir, '.git')), false)
  assert.ok(existsSync(join(result.dataDir, 'journal')))
  assert.ok(existsSync(join(result.dataDir, 'state')))
  assert.ok(existsSync(join(result.dataDir, 'config')))
})

test('persist: git 不可用时落盘照常，跳过提交/推送且不刷告警', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-nogit-persist-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  ensureDirs(dir)
  const cfg = {
    name: '阿鱼',
    userName: '',
    mood: { halfLifeHours: 6, debounceMs: 1000 },
    journal: { git: true, push: true, commitDebounceMs: 0, pushDebounceMs: 0, pullTimeoutMs: 50 },
  }
  const warn = []
  const log = { warn: (message) => warn.push(message), info() {}, debug() {} }
  const core = createStateCore({ cfg, dataDir: dir, deviceId: 'dev-a', log })
  core.record({ kind: 'seed', name: '阿鱼' })
  const persistence = createPersistence({ cfg, dataDir: dir, getCurrent: core.getCurrent, log, gitReady: false })

  persistence.persistSoon(0)
  persistence.scheduleCommit(0, true)
  await new Promise((resolve) => setTimeout(resolve, 30))
  persistence.dispose()

  assert.deepEqual(warn, [])
  assert.ok(existsSync(join(dir, 'state', 'state.json')))
  assert.ok(existsSync(join(dir, 'PROFILE.md')))
  assert.equal(existsSync(join(dir, '.git')), false)
})

test('bootstrap: git 可用时 gitReady=true 并初始化仓库', { skip: SKIP }, (t) => {
  const base = mkdtempSync(join(tmpdir(), 'persona-git-ready-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const info = []
  const warn = []
  const result = bootstrapData(
    { dataDir: join(base, 'store'), dshHome: join(base, 'dsh'), deviceId: 'test-device', journal: { git: true, remote: '' } },
    { info: (message) => info.push(message), warn: (message) => warn.push(message) },
  )
  assert.equal(result.gitReady, true)
  assert.deepEqual(warn, [])
  assert.equal(existsSync(join(result.dataDir, '.git')), true)
})
