import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ensureRepo, lastCommitTime } from '../src/git.js'
import { createPersistence } from '../src/wire/persist.js'
import { createStateCore } from '../src/wire/state.js'
import { ensureDirs } from '../src/store.js'

const GIT_AVAILABLE = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0
const SKIP = GIT_AVAILABLE ? false : '当前环境没有可用的 git'

function commitCount(dir) {
  const res = spawnSync('git', ['-C', dir, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' })
  return Number(res.stdout.trim()) || 0
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('persist: 最短提交间隔内攒成一条，到点提交；force 立即提交', { skip: SKIP }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-commit-interval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  ensureDirs(dir)
  ensureRepo(dir)
  const cfg = {
    name: '阿鱼',
    userName: '',
    mood: { halfLifeHours: 6, debounceMs: 1000 },
    journal: {
      git: true, push: false, remote: '', commitDebounceMs: 0, pushDebounceMs: 60_000, pullTimeoutMs: 50,
      commitIntervalMinutes: 0.02, // 1.2s，方便测试真实定时器
    },
  }
  const log = { warn() {}, info() {}, debug() {} }
  const core = createStateCore({ cfg, dataDir: dir, deviceId: 'dev-a', log })
  core.record({ kind: 'seed', name: '阿鱼' })
  const persistence = createPersistence({ cfg, dataDir: dir, getCurrent: core.getCurrent, log, deviceId: 'dev-a' })
  const deviceJournal = join(dir, 'journal', 'dev-a', '2026-12.jsonl')
  try {
    persistence.scheduleCommit(0)
    await sleep(80)
    assert.equal(commitCount(dir), 1)
    const firstAt = lastCommitTime(dir)
    assert.ok(firstAt > 0)

    // 间隔内的第二次 scheduleCommit 不能立刻提交
    mkdirSync(join(dir, 'journal', 'dev-a'), { recursive: true })
    writeFileSync(deviceJournal, 'one\n', 'utf8')
    persistence.scheduleCommit(0)
    await sleep(150)
    assert.equal(commitCount(dir), 1)
    // 再写一次，仍应合进同一条
    writeFileSync(deviceJournal, 'one\ntwo\n', 'utf8')
    persistence.scheduleCommit(0)
    await sleep(250)
    assert.equal(commitCount(dir), 1)

    // 到点才提交，且包含期间所有改动
    await sleep(900)
    assert.equal(commitCount(dir), 2)
    assert.match(spawnSync('git', ['-C', dir, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).stdout, /^gezhi: /)

    // force（设置页保存）不受间隔约束，立即提交
    writeFileSync(join(dir, 'pending.txt'), 'three\n', 'utf8')
    persistence.scheduleCommit(0, true)
    await sleep(80)
    assert.equal(commitCount(dir), 3)
  } finally {
    persistence.dispose()
  }
})

test('persist: 间隔内共享文件有改动就及时提交，设备专属改动继续攒着', { skip: SKIP }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-commit-shared-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  ensureDirs(dir)
  ensureRepo(dir)
  const cfg = {
    name: '阿鱼',
    userName: '',
    mood: { halfLifeHours: 6, debounceMs: 1000 },
    journal: {
      git: true, push: false, remote: '', commitDebounceMs: 0, pushDebounceMs: 60_000, pullTimeoutMs: 50,
      commitIntervalMinutes: 60, // 60 分钟：如果错误地等了间隔，测试会立刻发现
    },
  }
  const log = { warn() {}, info() {}, debug() {} }
  const core = createStateCore({ cfg, dataDir: dir, deviceId: 'dev-a', log })
  core.record({ kind: 'seed', name: '阿鱼' })
  const persistence = createPersistence({ cfg, dataDir: dir, getCurrent: core.getCurrent, log, deviceId: 'dev-a' })
  const deviceJournal = join(dir, 'journal', 'dev-a', '2026-12.jsonl')
  try {
    persistence.scheduleCommit(0)
    await sleep(80)
    assert.equal(commitCount(dir), 1)

    mkdirSync(join(dir, 'journal', 'dev-a'), { recursive: true })
    writeFileSync(deviceJournal, 'one\n', 'utf8')
    persistence.scheduleCommit(0)
    await sleep(120)
    assert.equal(commitCount(dir), 1, '设备专属日记应继续等间隔')

    // 共享文件（例如用户手写技能）出现：不等 60 分钟，防抖到点就提交，并把设备日记一起带上
    mkdirSync(join(dir, 'skills'), { recursive: true })
    writeFileSync(join(dir, 'skills', 'note.md'), 'shared\n', 'utf8')
    persistence.scheduleCommit(0)
    await sleep(120)
    assert.equal(commitCount(dir), 2, '共享文件改动应及时提交')
    const files = spawnSync('git', ['-C', dir, 'show', '--name-only', '--format=', 'HEAD'], { encoding: 'utf8' }).stdout
    assert.match(files, /skills\/note\.md/)
    assert.match(files, /journal\/dev-a\/2026-12\.jsonl/)

    // 提交后又只剩设备专属改动 → 重新受间隔约束
    writeFileSync(deviceJournal, 'one\ntwo\n', 'utf8')
    persistence.scheduleCommit(0)
    await sleep(120)
    assert.equal(commitCount(dir), 2)
  } finally {
    persistence.dispose()
  }
})
