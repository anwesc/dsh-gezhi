import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ensureRepo } from '../src/git.js'
import { createPersistence } from '../src/wire/persist.js'
import { createStateCore } from '../src/wire/state.js'
import { ensureDirs } from '../src/store.js'

const GIT_AVAILABLE = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0
const SKIP = GIT_AVAILABLE ? false : '当前环境没有可用的 git'

test('persist: 提交信息用带本机时区偏移的本地时间', { skip: SKIP }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-commit-time-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  ensureDirs(dir)
  ensureRepo(dir)
  const cfg = {
    name: '阿鱼',
    userName: '',
    mood: { halfLifeHours: 6, debounceMs: 1000 },
    journal: { git: true, push: false, remote: '', commitDebounceMs: 0, pushDebounceMs: 60_000, pullTimeoutMs: 50 },
  }
  const log = { warn() {}, info() {}, debug() {} }
  const core = createStateCore({ cfg, dataDir: dir, deviceId: 'dev-a', log })
  core.record({ kind: 'seed', name: '阿鱼' })
  const persistence = createPersistence({ cfg, dataDir: dir, getCurrent: core.getCurrent, log })
  try {
    persistence.scheduleCommit(0)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const subject = spawnSync('git', ['-C', dir, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).stdout.trim()
    const match = /^gezhi: (.+)$/.exec(subject)
    assert.ok(match, `unexpected commit subject: ${subject}`)
    assert.match(match[1], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
    assert.ok(Math.abs(Date.parse(match[1]) - Date.now()) < 15_000, '提交时间应接近本机当前时间')
    const identity = spawnSync('git', ['-C', dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>'], { encoding: 'utf8' }).stdout.trim()
    assert.equal(identity, 'gezhi <gezhi@localhost>|gezhi <gezhi@localhost>')
  } finally {
    persistence.dispose()
  }
})
