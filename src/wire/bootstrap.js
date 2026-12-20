/**
 * 启动准备：数据目录、设备 id、journal git 仓库。
 * 任何一步失败都只 warn + 退避，不阻断插件启动（设计红线 2）。
 */
import { join } from 'node:path'
import { existsSync, writeFileSync } from 'node:fs'

import { ensureDeviceId } from '../device.js'
import { ensureRepoScaffold } from '../scaffold.js'
import { ensureDirs, personaPaths } from '../store.js'
import { ensureRepo } from '../git.js'
import { migratePortableConfig } from '../config.js'
import { migrateLayout } from '../migrateLayout.js'

/**
 * @param {object} cfg loadConfig 的结果
 * @param {{ warn?: Function, info?: Function }} log
 * @returns {{ dataDir: string, paths: ReturnType<typeof personaPaths>, deviceId: string, gitReady: boolean }}
 */
export function bootstrapData(cfg, log) {
  const dataDir = cfg.dataDir
  try {
    // v1 → v2 目录分层：必须在 ensureDirs 前跑，否则空的 exports/ 会挡住 view/exports 的搬迁。
    const migration = migrateLayout(dataDir)
    if (migration.moved.length) log.info?.(`[personality] 存储仓库已迁移 ${migration.moved.length} 项到新布局`)
  } catch (error) {
    log.warn?.(`[personality] 仓库布局迁移失败（不影响记录）：${error.message}`)
  }
  ensureDirs(dataDir)
  const paths = personaPaths(dataDir)
  try {
    // 自描述仓库：新目录第一次见时放一份分层说明，已有文件不覆盖。
    ensureRepoScaffold(dataDir)
  } catch (error) {
    log.warn?.(`[personality] 仓库说明没写成（不影响记录）：${error.message}`)
  }
  try {
    const migrated = migratePortableConfig(cfg)
    if (!migrated.ok) log.warn?.(`[personality] 配置迁移跳过（不影响记录）：${migrated.error}`)
  } catch (error) {
    log.warn?.(`[personality] 配置迁移失败（不影响记录）：${error.message}`)
  }
  const keep = join(dataDir, 'journal', '.gitkeep')
  if (!existsSync(keep)) writeFileSync(keep, '', 'utf8')

  let deviceId
  try {
    deviceId = ensureDeviceId(join(cfg.dshHome, 'personality'), { override: cfg.deviceId })
  } catch (error) {
    log.warn?.(`[personality] deviceId 不可用，改用临时 id：${error.message}`)
    deviceId = `tmp-${process.pid.toString(16)}`
  }

  let gitReady = false
  if (cfg.journal.git) {
    const repo = ensureRepo(dataDir, { remote: cfg.journal.remote || undefined })
    if (repo.ok) gitReady = true
    else if (repo.code === 'no-git') log.info?.('[personality] 未找到 git，已跳过提交与同步（记录照常；装好 git 后重启即可启用）')
    else log.warn?.(`[personality] git 初始化失败（不影响记录，本次运行跳过提交与同步）：${repo.error}`)
  }

  return { dataDir, paths, deviceId, gitReady }
}
