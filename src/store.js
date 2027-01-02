/**
 * 落盘：state/state.json 是**缓存**，不是真源。
 * 读的时候先看缓存戳（含去重、排序后的事件内容摘要）对不对得上；对不上就重放。
 * 写一律 tmp → rename，断电最多丢一次，不会留半截 JSON。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { localIso, scanEvents, journalFileStamp } from './journal.js'
import { fold, STATE_VERSION } from './replay.js'
import { resolveHalfLifeHours } from './mood.js'
import { SKILLS_DIR_NAME } from './skills.js'
import { layoutPaths } from './layout.js'

export function personaPaths(dataDir) {
  return layoutPaths(dataDir)
}

export function ensureDirs(dataDir) {
  for (const dir of [
    dataDir,
    join(dataDir, 'journal'),
    join(dataDir, 'config'),
    join(dataDir, 'state'),
    join(dataDir, 'runtime'),
    join(dataDir, SKILLS_DIR_NAME),
  ]) {
    mkdirSync(dir, { recursive: true })
  }
}

/** 原子写：同目录 tmp → rename（跨盘 rename 会失败，所以 tmp 必须同目录） */
export function writeFileAtomic(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, content, 'utf8')
    renameSync(tmp, file)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // 清不动就算了，别掩盖原始错误
    }
    throw error
  }
}

export function writeJsonAtomic(file, value) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
}

export function readJson(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback
    const text = readFileSync(file, 'utf8').trim()
    if (!text) return fallback
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

function cacheStamp(state) {
  return state?.meta?.journal ?? null
}

// 状态核心按序追加到原数组；重扫和乱序重放都会产生新数组。保存时只补算新增事件。
const hashes = new WeakMap()
function stampOf(scan) {
  const last = scan.events[scan.events.length - 1]
  let memo = hashes.get(scan.events)
  if (!memo || memo.count > scan.events.length || memo.last !== scan.events[memo.count - 1]) {
    memo = { hash: createHash('sha256'), count: 0 }
    hashes.set(scan.events, memo)
  }
  while (memo.count < scan.events.length) {
    memo.hash.update(JSON.stringify(scan.events[memo.count])).update('\n')
    memo.count++
  }
  memo.last = last
  return { count: scan.events.length, lastId: last?.id ?? null, lastAt: last?.at ?? null, digest: memo.hash.copy().digest('hex') }
}

function sameStamp(a, b) {
  return Boolean(a && b && a.count === b.count && a.lastId === b.lastId && a.lastAt === b.lastAt && a.digest === b.digest)
}

function sameFoldOptions(meta, halfLifeHours) {
  return meta?.fold?.halfLifeHours === halfLifeHours
}

/**
 * 读当前状态。
 * @returns {{state:object, diagnostics:object, scan:object, cached:boolean, rebuilt:boolean}}
 */
export function loadState(dataDir, { forceRebuild = false, halfLifeHours } = {}) {
  const paths = personaPaths(dataDir)
  const scan = scanEvents(dataDir, { forceRebuild })
  const stamp = stampOf(scan)
  const hours = resolveHalfLifeHours(halfLifeHours)

  if (!forceRebuild) {
    const cached = readJson(paths.state, null)
    if (cached && cached.version === STATE_VERSION && sameStamp(cacheStamp(cached), stamp)
      && sameFoldOptions(cached.meta, hours) && stamp.count > 0) {
      return { state: cached.state, diagnostics: { applied: stamp.count, skipped: 0, skippedKinds: {} }, scan, cached: true, rebuilt: false }
    }
  }

  const { state, diagnostics } = fold(scan.events, { halfLifeHours: hours })
  return { state, diagnostics, scan, cached: false, rebuilt: true }
}

export function saveState(dataDir, state, scan, { halfLifeHours } = {}) {
  const paths = personaPaths(dataDir)
  const payload = {
    version: STATE_VERSION,
    meta: {
      journal: stampOf(scan ?? { events: [] }),
      /** state 里 mood 是按这个半衰期折叠出来的；配置一变缓存就得作废。 */
      fold: { halfLifeHours: resolveHalfLifeHours(halfLifeHours) },
      updatedAt: localIso(),
    },
    state,
  }
  writeJsonAtomic(paths.state, payload)
  return payload
}

/**
 * journal 的廉价指纹：目录里每个 jsonl 的名字、文件身份、大小和高精度时间。
 * 用来判断"外部有没有写过"（git pull、别的进程），比逐行扫描便宜得多；
 * 自己 append 之后也会刷新它，避免下一轮又全量扫一遍。
 */
export function journalFingerprint(dataDir, files) {
  const root = journalDir(dataDir)
  const parts = []
  try {
    if (!existsSync(root)) return ''
    for (const device of readdirSync(root, { withFileTypes: true })) {
      if (!device.isDirectory() || device.name.startsWith('.')) continue
      const dir = join(root, device.name)
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
        try {
          const file = join(dir, entry.name)
          const stamp = journalFileStamp(file)
          files?.set(file, stamp)
          parts.push(`${device.name}/${entry.name}:${stamp}`)
        } catch {
          // 并发删除：忽略
        }
      }
    }
  } catch {
    return ''
  }
  return parts.sort().join('|')
}

function journalDir(dataDir) {
  return join(dataDir, 'journal')
}
