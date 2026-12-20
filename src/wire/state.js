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
  let current = loadState(dataDir, foldOptions())
  let currentHalfLifeHours = halfLifeHours()
  /** journal 指纹：没变就不再扫；自己写事件时同步刷新 */
  let currentFp = journalFingerprint(dataDir)

  /**
   * 读状态：先比 journal 指纹，没变就直接用内存里的；
   * 变了才重新扫 journal（外部 git pull / 别的进程写过）。
   */
  function refresh() {
    const fp = journalFingerprint(dataDir)
    const hours = halfLifeHours()
    if (current && fp === currentFp && hours === currentHalfLifeHours) return current
    current = loadState(dataDir, { halfLifeHours: hours })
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
    appendEvent(dataDir, deviceId, event)
    const last = base.scan.events[base.scan.events.length - 1]
    const ordered = !last || event.at > last.at || (event.at === last.at && event.id > last.id)
    if (ordered && applyEvent(base.state, event, opts)) {
      base.scan.events.push(event)
      current = base
    } else {
      // 乱序（backdate 的 when）或应用失败：老老实实全量重放
      current = loadState(dataDir, { forceRebuild: true, ...opts })
    }
    currentFp = journalFingerprint(dataDir)
    onRecord?.(event)
    if (cfg.debug) log.debug?.(`[personality] ${kind} ${JSON.stringify(payload).slice(0, 200)}`)
    return event
  }

  return { getCurrent: () => current, refresh, record }
}
