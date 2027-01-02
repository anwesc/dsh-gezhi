import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendEvent, scanEvents } from '../src/journal.js'
import { loadState, saveState } from '../src/store.js'
import { createStateCore } from '../src/wire/state.js'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gezhi-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const seed = { id: 'a', at: '2026-05-03T12:00:00Z', kind: 'seed', name: '甲' }
  const file = appendEvent(dir, 'a', seed)
  return { dir, file, seed }
}

function live(dir) {
  return createStateCore({ dataDir: dir, deviceId: 'a', cfg: {}, log: {} })
}

function compare(core, dir) {
  const current = core.refresh()
  const full = loadState(dir, { forceRebuild: true })
  assert.deepEqual(current.scan, full.scan)
  assert.deepEqual(current.state, full.state)
}

test('状态核心：跨时区乱序时按实际时间而非本地字符串排序', t => {
  const { dir, file, seed } = fixture(t)
  writeFileSync(file, JSON.stringify({ ...seed, at: '2026-05-03T12:00:00-12:00' }) + '\n')
  const core = live(dir)
  core.record({ kind: 'rename', name: '乙', when: new Date('2026-05-03T23:30:00Z') })
  compare(core, dir)
  assert.equal(core.refresh().state.profile.name, '甲')
})

test('状态核心：无换行的末条或残行不会吞掉下一次写入，连续追加与强制重放相同', t => {
  const { dir, file, seed } = fixture(t)
  writeFileSync(file, JSON.stringify(seed))
  const core = live(dir)
  core.record({ kind: 'rename', name: '乙', when: new Date('2026-05-04T12:00:00Z') })
  compare(core, dir)
  appendFileSync(file, '{"broken":')
  for (let i = 0; i < 25; i++) core.record({ kind: 'rename', name: `名字${i}`, when: new Date(Date.UTC(2026, 4, 5, 12, 0, i)) })
  compare(core, dir)
  assert.equal(core.refresh().scan.stats.bad, 1)
  assert.equal(core.refresh().state.profile.name, '名字24')
})

test('状态核心：同长度同步替换和本地追加期间的其它设备事件均立即可见', t => {
  const { dir, file, seed } = fixture(t)
  const core = live(dir)
  saveState(dir, core.refresh().state, core.refresh().scan)
  writeFileSync(file + '.new', JSON.stringify({ ...seed, name: '乙' }) + '\n')
  renameSync(file + '.new', file)
  assert.equal(core.refresh().state.profile.name, '乙')
  // 在 refresh 和本机写入之间插入一条跨设备事件，精确模拟同步窗口。
  const marker = { toJSON() { appendEvent(dir, 'b', { ...seed, id: 'b', name: '丙' }); return true } }
  core.record({ kind: 'rename', name: '丁', marker, when: new Date('2026-05-04T12:00:00Z') })
  compare(core, dir)
  assert.equal(core.refresh().scan.events.length, 3)
})

test('增量读取：半个中文字符、无换行尾行、坏行与重复事件保持全扫语义', t => {
  const { dir, file, seed } = fixture(t)
  const line = Buffer.from(JSON.stringify({ ...seed, id: 'b', name: '乙' }))
  const cut = line.indexOf('乙') + 1
  appendFileSync(file, line.subarray(0, cut))
  const first = scanEvents(dir)
  assert.equal(first.stats.bad, 1)
  first.events[0].name = '不应污染缓存'
  appendFileSync(file, line.subarray(cut))
  assert.deepEqual(scanEvents(dir).events.map(e => e.name), ['甲', '乙'])
  appendFileSync(file, '\n坏行\n')
  appendEvent(dir, 'b', { ...seed, name: '重复' })
  const scan = scanEvents(dir)
  assert.deepEqual(scan.stats, { files: 2, lines: 4, bad: 1 })
  assert.deepEqual(scan, scanEvents(dir, { forceRebuild: true }))
  writeFileSync(file, '')
  assert.equal(scanEvents(dir).events[0].name, '重复')
})

test('增量读取：同条数同末条的外部替换不误用状态缓存，改写并追加也重读前缀', t => {
  const { dir, file, seed } = fixture(t)
  const last = { ...seed, kind: 'message', id: 'c', text: 'hello', role: 'user' }
  appendEvent(dir, 'a', last)
  const initial = loadState(dir)
  saveState(dir, initial.state, initial.scan)
  assert.equal(loadState(dir).cached, true)
  const text = name => JSON.stringify({ ...seed, name }) + '\n' + JSON.stringify(last) + '\n'
  writeFileSync(file + '.new', text('乙'))
  renameSync(file + '.new', file)
  const changed = loadState(dir)
  assert.equal(changed.cached, false)
  assert.equal(changed.state.profile.name, '乙')
  writeFileSync(file, text('丙') + 'bad\n')
  assert.equal(scanEvents(dir).events[0].name, '丙')
  assert.deepEqual(loadState(dir).scan, loadState(dir, { forceRebuild: true }).scan)
})
