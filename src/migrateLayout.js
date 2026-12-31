/**
 * v1 → v2 存储仓库布局的一次性迁移（幂等、只在启动时跑）。
 *
 * v1：根目录 config.json / state.json / distill.json / user-review.json，
 *     派生和导出都挤在 view/ 里。
 * v2：根目录只留 README.md、PERSONA.md、USER.md、EXPORT.md；
 *     JSON 进 config/、state/、runtime/，导出 zip 进 exports/。
 * v2 早期的 PROFILE.md 也归到这里：启动时改名成 PERSONA.md。
 *
 * 规则：只移动、不覆盖；目标已存在就保留目标（新文件），旧文件原样留下。
 * 用户可能正在用旧版本插件，或者自己改过仓库；所以任何一步失败都交给调用方 warn，不阻断启动。
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { upgradeGitignore } from './git.js'
import { migrateStorageReadme } from './scaffold.js'

const FILE_MOVES = [
  ['config.json', 'config/config.json'],
  ['state.json', 'state/state.json'],
  ['distill.json', 'runtime/distill.json'],
  ['user-review.json', 'runtime/user-review.json'],
  ['view/PROFILE.md', 'PERSONA.md'],
  ['PROFILE.md', 'PERSONA.md'],
  ['view/USER.md', 'USER.md'],
  ['view/EXPORT.md', 'EXPORT.md'],
]

function moveFile(root, from, to, moved) {
  const source = join(root, from)
  const target = join(root, to)
  if (!existsSync(source) || existsSync(target)) return
  mkdirSync(dirname(target), { recursive: true })
  renameSync(source, target)
  moved.push(`${from} → ${to}`)
}

function moveDirContents(root, from, to, moved) {
  const source = join(root, from)
  const target = join(root, to)
  if (!existsSync(source)) return
  let entries
  try {
    entries = readdirSync(source)
  } catch {
    return
  }
  for (const entry of entries) {
    const fromPath = join(source, entry)
    const toPath = join(target, entry)
    if (existsSync(toPath)) continue
    mkdirSync(target, { recursive: true })
    renameSync(fromPath, toPath)
    moved.push(`${from}/${entry} → ${to}/${entry}`)
  }
}

function removeDirIfEmpty(dir) {
  try {
    if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir)
  } catch {
    /* 不是空目录或权限不够：留着，不影响数据 */
  }
}

/**
 * 执行 v1 → v2 迁移。重复调用是安全的（已经搬过的不会再有源文件）。
 * @param {string} dataDir
 * @returns {{ moved: string[], readme: boolean, gitignore: boolean }}
 */
export function migrateLayout(dataDir) {
  const moved = []
  for (const [from, to] of FILE_MOVES) moveFile(dataDir, from, to, moved)
  moveDirContents(dataDir, 'view/exports', 'exports', moved)

  // 只清理已空的旧目录，绝不递归删除（用户可能在里面放了自己的东西）。
  for (const dir of ['view/exports', 'view']) removeDirIfEmpty(join(dataDir, dir))

  let readme = false
  let gitignore = false
  try {
    readme = migrateStorageReadme(dataDir)
  } catch {
    /* README 只是说明，失败不影响数据 */
  }
  try {
    gitignore = upgradeGitignore(dataDir)
  } catch {
    /* .gitignore 升级失败最多让派生文件被提交一次 */
  }
  return { moved, readme, gitignore }
}
