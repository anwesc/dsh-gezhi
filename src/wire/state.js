/**
 * 状态核心：内存里的 current + journal 指纹，refresh() 读、record() 写。
 * record 是唯一写入口：所有状态变化都 append 成事件进 journal，state 只是缓存。
 */
import { appendEvent, makeEvent } from '../journal.js'
import { applyEvent } from '../replay.js'
import { journalFingerprint, loadState } from '../store.js'
import { resolveHalfLifeHours } from '../mood.js'

/**
 * @param {{ cfg: object, dataDir: string, deviceId: string, log: any, onRecord?: (event: object) => void }} deps
 */
export function createStateCore({ cfg, dataDir, deviceId, log, onRecord }) {
  /** 重放用的半衰期跟配置走；设置页 reloadConfig 原地改了 cfg 后，refresh 会发现并重建。 */
  const halfLifeHours = () => resolveHalfLifeHours(cfg.mood?.halfLifeHours)
  const foldOptions = () => ({ halfLifeHours: halfLifeHours() })
  // 先取指纹再加载：加载期间的外部追加不能被事后取得的新指纹掩盖。
  let files = new Map()
  let currentFp = journalFingerprint(dataDir, files)
  let current = loadState(dataDir, foldOptions())
  let currentHalfLifeHours = halfLifeHours()

  /**
   * 读状态：先比 journal 指纹，没变就直接用内存里的；
   * 变了才重新扫 journal（外部 git pull / 别的进程写过）。
   */
  function refresh() {
    const next = new Map()
    const fp = journalFingerprint(dataDir, next)
    const hours = halfLifeHours()
    if (current && fp === currentFp && hours === currentHalfLifeHours) return current
    current = loadState(dataDir, { halfLifeHours: hours })
    files = next
    currentFp = fp
    currentHalfLifeHours = hours
    return current
  }

  /** 唯一写入口：所有状态变化都从这里进 journal */
  function record(draft) {
    const { kind, when, ...payload } = draft
    const event = makeEvent(kind, deviceId, payload, when instanceof Date ? when : new Date())
    // 先把状态追到最新，再写：这样新事件能直接 apply，不用为一条事件重放整份 journal
    const base = refresh()
    const opts = foldOptions()
    const receipt = {}
    const file = appendEvent(dataDir, deviceId, event, receipt)
    const next = new Map()
    const fp = journalFingerprint(dataDir, next)
    // 仅当文件集合中唯一的变化恰好是本次追加时才走单条应用路径。
    const existed = files.has(file)
    const [dev, ino, size] = next.get(file)?.split(':') ?? []
    const onlyOurs = (existed ? files.get(file) === receipt.before : receipt.size === 0n)
      && next.size === files.size + (existed ? 0 : 1)
      && receipt.before.startsWith(`${dev}:${ino}:`) && size === String(receipt.expected)
      && [...files].every(([path, stamp]) => path === file || next.get(path) === stamp)
    const last = base.scan.events[base.scan.events.length - 1]
    const delta = last ? Date.parse(event.at) - Date.parse(last.at) : 1
    const ordered = delta > 0 || (delta === 0 && event.id > last.id)
    if (onlyOurs && ordered && !Object.hasOwn(payload, 'id') && applyEvent(base.state, event, opts)) {
      base.scan.events.push(event)
      base.scan.stats.lines++
      base.scan.stats.files = next.size
      base.diagnostics.applied++
      current = base
    } else {
      // 并发修改、乱序、外部指定 ID 可能重复或应用失败：以落盘重放为准。
      current = loadState(dataDir, { forceRebuild: true, ...opts })
    }
    files = next
    currentFp = fp
    onRecord?.(event)
    if (cfg.debug) log.debug?.(`[personality] ${kind} ${JSON.stringify(payload).slice(0, 200)}`)
    return event
  }

  return { getCurrent: () => current, refresh, record }
}
