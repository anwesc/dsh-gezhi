/**
 * 存储仓库目录布局（v2）：
 * 根目录只放人读的 markdown（README / PERSONA / USER / EXPORT），
 * JSON 各回各的文件夹：config/config.json、state/state.json、
 * runtime/{distill,user-review}.json、index/vectors.json；
 * journal/ 与 skills/ 保持不变。
 *
 * 旧版布局（v1）是根目录的 config.json、state.json、distill.json、
 * user-review.json，以及 view/{PROFILE,USER,EXPORT}.md 和 view/exports/；
 * v2 早期的人读档案叫 PROFILE.md，现在改名为 PERSONA.md（与 USER.md 成对）。
 * 这里只定义路径；旧布局的兼容读取和搬迁见 migrateLayout.js / config.js。
 */
import { join } from 'node:path'

export const LAYOUT = Object.freeze({
  configDir: 'config',
  configFile: 'config/config.json',
  stateDir: 'state',
  stateFile: 'state/state.json',
  runtimeDir: 'runtime',
  distillFile: 'runtime/distill.json',
  userReviewFile: 'runtime/user-review.json',
  growthReviewFile: 'runtime/growth-review.json',
  profileFile: 'PERSONA.md',
  userModelFile: 'USER.md',
  exportDocFile: 'EXPORT.md',
  exportsDir: 'exports',
  indexDir: 'index',
  journalDir: 'journal',
  skillsDir: 'skills',
})

export const LEGACY_LAYOUT = Object.freeze({
  configFile: 'config.json',
  stateFile: 'state.json',
  distillFile: 'distill.json',
  userReviewFile: 'user-review.json',
  viewDir: 'view',
  /** v2 早期的档案名，启动时迁到 PERSONA.md */
  profileFileV2: 'PROFILE.md',
  profileFile: 'view/PROFILE.md',
  userModelFile: 'view/USER.md',
  exportDocFile: 'view/EXPORT.md',
  exportsDir: 'view/exports',
})

/** 新布局的完整路径表；dataDir 是存储仓库根目录。 */
export function layoutPaths(dataDir) {
  return {
    root: dataDir,
    journal: join(dataDir, LAYOUT.journalDir),
    skills: join(dataDir, LAYOUT.skillsDir),
    configDir: join(dataDir, LAYOUT.configDir),
    configFile: join(dataDir, LAYOUT.configFile),
    stateDir: join(dataDir, LAYOUT.stateDir),
    state: join(dataDir, LAYOUT.stateFile),
    runtimeDir: join(dataDir, LAYOUT.runtimeDir),
    distill: join(dataDir, LAYOUT.distillFile),
    userReview: join(dataDir, LAYOUT.userReviewFile),
    growthReview: join(dataDir, LAYOUT.growthReviewFile),
    profile: join(dataDir, LAYOUT.profileFile),
    userModel: join(dataDir, LAYOUT.userModelFile),
    exportDoc: join(dataDir, LAYOUT.exportDocFile),
    exports: join(dataDir, LAYOUT.exportsDir),
    indexDir: join(dataDir, LAYOUT.indexDir),
  }
}

/** 可移植配置的新位置（供 config/settingsApi 共用）。 */
export function repoConfigPath(dataDir) {
  return join(dataDir, LAYOUT.configFile)
}

/** 旧版根目录 config.json；只用于兼容读取和一次性搬迁。 */
export function legacyRepoConfigPath(dataDir) {
  return join(dataDir, LEGACY_LAYOUT.configFile)
}
