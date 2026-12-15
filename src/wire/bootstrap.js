/**
 * 启动准备：数据目录、设备 id、journal git 仓库。
 * 任何一步失败都只 warn + 退避，不阻断插件启动（设计红线 2）。
 */
import { join } from 'node:path'
import { existsSync, writeFileSync } from 'node:fs'

import { ensureDeviceId } from '../device.js'
import { ensureDirs, personaPaths } from '../store.js'
import { ensureRepo } from '../git.js'

/**
 * @param {object} cfg loadConfig 的结果
 * @param {{ warn?: Function }} log
 * @returns {{ dataDir: string, paths: ReturnType<typeof personaPaths>, deviceId: string }}
 */
export function bootstrapData(cfg, log) {
  const dataDir = cfg.dataDir
  ensureDirs(dataDir)
  const paths = personaPaths(dataDir)
  const keep = join(dataDir, 'journal', '.gitkeep')
  if (!existsSync(keep)) writeFileSync(keep, '', 'utf8')

  let deviceId
  try {
    deviceId = ensureDeviceId(join(cfg.dshHome, 'personality'), { override: cfg.deviceId })
  } catch (error) {
    log.warn?.(`[personality] deviceId 不可用，改用临时 id：${error.message}`)
    deviceId = `tmp-${process.pid.toString(16)}`
  }

  if (cfg.journal.git) {
    const repo = ensureRepo(dataDir, { remote: cfg.journal.remote || undefined })
    if (!repo.ok) log.warn?.(`[personality] git 初始化失败（不影响记录）：${repo.error}`)
  }

  return { dataDir, paths, deviceId }
}
