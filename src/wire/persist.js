/**
 * 落盘与同步：state/PROFILE 防抖写入 → git commit 防抖 → push 防抖；
 * 另带向量库的异步同步。所有计时器归这里管，dispose() 统一清掉。
 */
import { writeProfile } from '../render.js'
import { saveState } from '../store.js'
import { commitAll, createBackoff, hasRemote, sync } from '../git.js'
import { loadVectors, syncVectors } from '../vectors.js'
import { resolveHalfLifeHours } from '../mood.js'

/**
 * @param {{ cfg: object, dataDir: string, getCurrent: () => any, log: any, gitReady?: boolean }} deps
 *   gitReady：启动时 git 是否可用（见 bootstrapData）。false 时照常落盘，但本次运行不再尝试提交/推送。
 */
export function createPersistence({ cfg, dataDir, getCurrent, log, gitReady = true }) {
  const backoff = createBackoff()
  let persistTimer = null
  let commitTimer = null
  let pushTimer = null
  let commitForce = false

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
    const res = commitAll(dataDir, `personality: ${new Date().toISOString().slice(0, 19)}Z`)
    if (!res.ok) {
      log.warn?.(`[personality] git commit 失败：${res.message}`)
      return
    }
    if (res.code === 'nothing') return
    schedulePush()
  }

  /** force：设置页刚把可移植配置写进仓库时用，哪怕这次顺手把 git 关了也先把改动提交掉 */
  function scheduleCommit(delayMs = cfg.journal.commitDebounceMs, force = false) {
    if (!gitReady) return
    if (!force && !cfg.journal.git) return
    if (force) commitForce = true
    if (commitTimer) return
    commitTimer = setTimeout(() => {
      commitTimer = null
      const forced = commitForce
      commitForce = false
      flushCommit(forced)
    }, Math.max(0, delayMs))
    commitTimer.unref?.()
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
      commitAll(dataDir, 'personality: shutdown flush')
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
