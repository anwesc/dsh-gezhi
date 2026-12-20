/**
 * 落盘与同步：state/PROFILE 防抖写入 → git commit 防抖 → push 防抖；
 * 另带向量库的异步同步。所有计时器归这里管，dispose() 统一清掉。
 */
import { writeProfile } from '../render.js'
import { saveState } from '../store.js'
import { changedPaths, commitAll, createBackoff, hasRemote, lastCommitTime, sync } from '../git.js'
import { localIso } from '../journal.js'
import { loadVectors, syncVectors } from '../vectors.js'
import { resolveHalfLifeHours } from '../mood.js'

/**
 * @param {{ cfg: object, dataDir: string, getCurrent: () => any, log: any, gitReady?: boolean, deviceId?: string }} deps
 *   gitReady：启动时 git 是否可用（见 bootstrapData）。false 时照常落盘，但本次运行不再尝试提交/推送。
 *   deviceId：本机设备 id；journal/<deviceId>/ 是只属于这台设备的日记，允许攒着晚点提交。
 */
export function createPersistence({ cfg, dataDir, getCurrent, log, gitReady = true, deviceId = '' }) {
  const backoff = createBackoff()
  let persistTimer = null
  let commitTimer = null
  let commitTimerAt = 0
  let pushTimer = null
  let commitForce = false
  /** 上一次提交的时间；重启时从 git 读回来，节流窗口不因重启清空。 */
  let lastCommitAt = gitReady && cfg.journal?.git ? lastCommitTime(dataDir) : 0

  function commitIntervalMs() {
    const minutes = Number(cfg.journal?.commitIntervalMinutes)
    return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0
  }

  /**
   * 只有 journal/<自己的 deviceId>/ 下的改动才算“设备专属”。
   * 其它任何路径（config、skills、runtime 计数…）是共享的，应该及时提交，不等待提交间隔。
   * 问不到 git（或没传 deviceId）时按 false 处理：不确定就按旧的及时提交行为走。
   */
  function onlyDeviceChanges() {
    if (!deviceId) return false
    const res = changedPaths(dataDir)
    if (!res.ok) return false
    const prefix = `journal/${deviceId}/`
    return res.paths.length > 0 && res.paths.every((path) => path.startsWith(prefix))
  }

  /** 安排下一次提交检查。更早的检查会取代更晚的；force 的立即提交能插队。 */
  function armCommit(waitMs) {
    const wait = Math.max(0, waitMs)
    const at = Date.now() + wait
    if (commitTimer && at >= commitTimerAt) return
    if (commitTimer) clearTimeout(commitTimer)
    commitTimerAt = at
    commitTimer = setTimeout(() => {
      commitTimer = null
      commitTimerAt = 0
      const forced = commitForce
      commitForce = false
      flushCommit(forced)
    }, wait)
    commitTimer.unref?.()
  }

  function persistNow() {
    try {
      const current = getCurrent()
      saveState(dataDir, current.state, current.scan, { halfLifeHours: resolveHalfLifeHours(cfg.mood?.halfLifeHours) })
      writeProfile(dataDir, current.state, Date.now(), { mood: cfg.mood, name: cfg.name, userName: cfg.userName })
    } catch (error) {
      log.warn?.(`[personality] 写入 state/PROFILE 失败：${error.message}`)
    }
  }

  function doPush() {
    if (!gitReady || !cfg.journal.push || !hasRemote(dataDir)) return
    if (!backoff.ready()) return
    const pushed = sync(dataDir, { timeout: cfg.journal.pullTimeoutMs })
    if (!pushed.ok) {
      backoff.fail(pushed.message)
      log.warn?.(`[personality] ${pushed.message}`)
    } else {
      backoff.reset()
    }
  }

  /** push 单独防抖：连着几轮对话只推一次，别每次都去碰网络 */
  function schedulePush() {
    if (!gitReady || !cfg.journal.push || !hasRemote(dataDir)) return
    if (pushTimer) return
    pushTimer = setTimeout(() => {
      pushTimer = null
      doPush()
    }, Math.max(0, cfg.journal.pushDebounceMs))
    pushTimer.unref?.()
  }

  function flushCommit(force = false) {
    if (!gitReady) return
    if (!force && !cfg.journal.git) return
    persistNow()
    // 只有设备专属日记的改动才受「最短提交间隔」约束；
    // 共享文件（设置、技能、runtime 计数…）一有改动就按防抖到点提交。
    if (!force) {
      const interval = commitIntervalMs()
      if (interval > 0 && lastCommitAt > 0) {
        const remaining = lastCommitAt + interval - Date.now()
        if (remaining > 0 && onlyDeviceChanges()) {
          armCommit(remaining)
          return
        }
      }
    }
    const res = commitAll(dataDir, `gezhi: ${localIso()}`)
    if (!res.ok) {
      log.warn?.(`[personality] git commit 失败：${res.message}`)
      return
    }
    if (res.code === 'nothing') return
    lastCommitAt = Date.now()
    schedulePush()
  }

  /**
   * force：设置页刚把可移植配置写进仓库时用，哪怕这次顺手把 git 关了也先把改动提交掉。
   * 只有设备专属 journal 改动受「最短提交间隔」约束：距上次提交不足间隔就顺延，期间的改动合成一条；
   * 其它共享路径一有改动即按防抖提交，且可把更晚的等待提前。force 会立即提交。
   */
  function scheduleCommit(delayMs = cfg.journal.commitDebounceMs, force = false) {
    if (!gitReady) return
    if (!force && !cfg.journal.git) return
    if (force) {
      commitForce = true
      armCommit(0)
      return
    }
    armCommit(Math.max(0, delayMs))
  }

  function persistSoon(delayMs = cfg.mood.debounceMs) {
    if (persistTimer) return
    persistTimer = setTimeout(() => {
      persistTimer = null
      persistNow()
      scheduleCommit()
    }, Math.max(0, delayMs))
    persistTimer.unref?.()
  }

  /** 卸载：清计时器，最后落一次盘并推送 */
  function dispose() {
    if (persistTimer) clearTimeout(persistTimer)
    if (commitTimer) clearTimeout(commitTimer)
    if (pushTimer) clearTimeout(pushTimer)
    persistTimer = commitTimer = pushTimer = null
    persistNow()
    if (gitReady && cfg.journal.git) {
      const res = commitAll(dataDir, `gezhi: ${localIso()} (shutdown flush)`)
      if (res.ok && res.code === 'committed') lastCommitAt = Date.now()
      doPush()
    }
  }

  return { persistNow, persistSoon, scheduleCommit, dispose }
}

/**
 * 向量同步：异步、可失败，失败只是少一路召回。没有 embedder 时全是空操作。
 * @param {{ embedder: any, dataDir: string, refresh: () => any, log: any }} deps
 */
export function createVectorSync({ embedder, dataDir, refresh, log }) {
  let store = embedder ? loadVectors(dataDir, embedder.id) : null
  let timer = null
  let busy = false
  let rerun = false
  let disposed = false

  async function run() {
    if (disposed || !embedder) return
    if (busy) {
      rerun = true
      return
    }
    busy = true
    try {
      const messages = (refresh().scan?.events ?? []).filter((event) => event.kind === 'message')
      store = await syncVectors({ dataDir, messages, embedder, store })
      log.debug?.(`[personality] 向量已同步：${store.items.length} 条`)
    } catch (error) {
      log.warn?.(`[personality] 向量同步失败（继续用字面检索）：${error.message}`)
    } finally {
      busy = false
      if (rerun) {
        rerun = false
        schedule(0)
      }
    }
  }

  function schedule(delayMs = 1500) {
    if (disposed || !embedder || timer || rerun) return
    timer = setTimeout(() => {
      timer = null
      void run()
    }, delayMs)
    timer.unref?.()
  }

  function dispose() {
    disposed = true
    rerun = false
    if (timer) clearTimeout(timer)
    timer = null
  }

  return { store: () => store, schedule, dispose }
}
