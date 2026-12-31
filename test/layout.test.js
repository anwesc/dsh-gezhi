/**
 * v2 存储布局：根目录只放人读的 Markdown，JSON 进各自文件夹；旧 v1 自动迁移。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { bootstrapData } from '../src/wire/bootstrap.js'
import { GITIGNORE, upgradeGitignore } from '../src/git.js'
import { layoutPaths } from '../src/layout.js'
import { migrateLayout } from '../src/migrateLayout.js'
import { storageReadme } from '../src/scaffold.js'

const LEGACY_GITIGNORE = ['# 派生缓存，可从 journal 重放', 'state.json', 'view/', '*.tmp', ''].join('\n')

/** 旧模板里有、新模板里已经改掉的几行就够触发自动改写。 */
const LEGACY_README = [
  '# 人格仓库',
  '| 重放缓存 | state.json | 从 journal 重放出来的快照。 | 否 |',
  '| 人读投影 | view/PROFILE.md、view/USER.md | 重放时重写。 | 否 |',
  '',
].join('\n')

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), 'persona-layout-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** 造一个最小但完整的 v1 仓库。 */
function seedLegacyRepo(dir) {
  writeFileSync(join(dir, 'config.json'), '{"mood":{"halfLifeHours":9}}\n', 'utf8')
  writeFileSync(join(dir, 'state.json'), '{"version":2}\n', 'utf8')
  writeFileSync(join(dir, 'distill.json'), '{"count":1}\n', 'utf8')
  writeFileSync(join(dir, 'user-review.json'), '{"count":2}\n', 'utf8')
  mkdirSync(join(dir, 'view', 'exports'), { recursive: true })
  writeFileSync(join(dir, 'view', 'PROFILE.md'), '# 旧档案\n', 'utf8')
  writeFileSync(join(dir, 'view', 'USER.md'), '# 旧用户模型\n', 'utf8')
  writeFileSync(join(dir, 'view', 'EXPORT.md'), '# 旧导出\n', 'utf8')
  writeFileSync(join(dir, 'view', 'exports', 'old.zip'), 'zip\n', 'utf8')
  writeFileSync(join(dir, 'README.md'), LEGACY_README, 'utf8')
  writeFileSync(join(dir, '.gitignore'), LEGACY_GITIGNORE, 'utf8')
}

test('layout: v2 路径表把 JSON 放回各自文件夹，人读 Markdown 留在根目录', () => {
  const dir = join('D:', 'store')
  const paths = layoutPaths(dir)
  assert.equal(paths.root, dir)
  assert.equal(paths.configFile, join(dir, 'config', 'config.json'))
  assert.equal(paths.state, join(dir, 'state', 'state.json'))
  assert.equal(paths.distill, join(dir, 'runtime', 'distill.json'))
  assert.equal(paths.userReview, join(dir, 'runtime', 'user-review.json'))
  assert.equal(paths.profile, join(dir, 'PERSONA.md'))
  assert.equal(paths.userModel, join(dir, 'USER.md'))
  assert.equal(paths.exportDoc, join(dir, 'EXPORT.md'))
  assert.equal(paths.exports, join(dir, 'exports'))
  assert.equal(paths.journal, join(dir, 'journal'))
  assert.equal(paths.skills, join(dir, 'skills'))
})

test('布局迁移：v1 文件全部搬到 v2，空 view 被清掉，README 与 .gitignore 升级，重复执行安全', (t) => {
  const { dir, cleanup } = tmp()
  t.after(cleanup)
  seedLegacyRepo(dir)

  const first = migrateLayout(dir)
  assert.equal(first.moved.length, 8)
  assert.equal(first.readme, true)
  assert.equal(first.gitignore, true)

  assert.equal(readFileSync(join(dir, 'config', 'config.json'), 'utf8'), '{"mood":{"halfLifeHours":9}}\n')
  assert.equal(readFileSync(join(dir, 'state', 'state.json'), 'utf8'), '{"version":2}\n')
  assert.equal(readFileSync(join(dir, 'runtime', 'distill.json'), 'utf8'), '{"count":1}\n')
  assert.equal(readFileSync(join(dir, 'runtime', 'user-review.json'), 'utf8'), '{"count":2}\n')
  assert.equal(readFileSync(join(dir, 'PERSONA.md'), 'utf8'), '# 旧档案\n')
  assert.equal(readFileSync(join(dir, 'USER.md'), 'utf8'), '# 旧用户模型\n')
  assert.equal(readFileSync(join(dir, 'EXPORT.md'), 'utf8'), '# 旧导出\n')
  assert.equal(readFileSync(join(dir, 'exports', 'old.zip'), 'utf8'), 'zip\n')

  for (const old of ['config.json', 'state.json', 'distill.json', 'user-review.json', 'view']) {
    assert.equal(existsSync(join(dir, old)), false, `${old} 应已搬走`)
  }
  assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), storageReadme())
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), GITIGNORE)

  const second = migrateLayout(dir)
  assert.deepEqual(second, { moved: [], readme: false, gitignore: false })
})

test('布局迁移：目标已有文件时保留新文件、不覆盖，用户放在 view/ 里的杂物也不动', (t) => {
  const { dir, cleanup } = tmp()
  t.after(cleanup)
  seedLegacyRepo(dir)
  mkdirSync(join(dir, 'state'), { recursive: true })
  mkdirSync(join(dir, 'config'), { recursive: true })
  writeFileSync(join(dir, 'state', 'state.json'), '{"version":2,"new":true}\n', 'utf8')
  writeFileSync(join(dir, 'config', 'config.json'), '{"mood":{"halfLifeHours":3}}\n', 'utf8')
  writeFileSync(join(dir, 'USER.md'), '# 新用户模型\n', 'utf8')

  migrateLayout(dir)

  assert.equal(readFileSync(join(dir, 'state', 'state.json'), 'utf8'), '{"version":2,"new":true}\n')
  assert.equal(readFileSync(join(dir, 'config', 'config.json'), 'utf8'), '{"mood":{"halfLifeHours":3}}\n')
  assert.equal(readFileSync(join(dir, 'USER.md'), 'utf8'), '# 新用户模型\n')
  // 冲突的旧文件原样留着，之后由用户自己判断怎么处理。
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), '{"version":2}\n')
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), '{"mood":{"halfLifeHours":9}}\n')
  assert.equal(readFileSync(join(dir, 'view', 'USER.md'), 'utf8'), '# 旧用户模型\n')
  // 其它能搬的照常搬
  assert.equal(readFileSync(join(dir, 'runtime', 'distill.json'), 'utf8'), '{"count":1}\n')

  mkdirSync(join(dir, 'view'), { recursive: true })
  writeFileSync(join(dir, 'view', 'notes.txt'), '自己放的\n', 'utf8')
  migrateLayout(dir)
  assert.equal(readFileSync(join(dir, 'view', 'notes.txt'), 'utf8'), '自己放的\n')
})

test('布局迁移：用户自己改过的 README / .gitignore 原样保留', (t) => {
  const { dir, cleanup } = tmp()
  t.after(cleanup)
  writeFileSync(join(dir, 'README.md'), '# 我自己的说明\n', 'utf8')
  writeFileSync(join(dir, '.gitignore'), 'secret.txt\n', 'utf8')

  const result = migrateLayout(dir)
  assert.equal(result.readme, false)
  assert.equal(result.gitignore, false)
  assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), '# 我自己的说明\n')
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'secret.txt\n')
  assert.equal(upgradeGitignore(dir), false)
})

test('布局迁移：启动时先迁移，再建目录和脚手架，新写入配置走 v2 位置', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'persona-layout-boot-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const dir = join(base, 'store')
  const dshHome = join(base, 'dsh')
  mkdirSync(dir, { recursive: true })
  seedLegacyRepo(dir)
  const cfg = { dataDir: dir, dshHome, deviceId: 'test-device', journal: { git: false } }
  const logs = []

  const result = bootstrapData(cfg, { warn: (message) => logs.push(message), info: () => {} })

  assert.equal(result.dataDir, dir)
  assert.deepEqual(logs, [])
  assert.deepEqual(readdirSync(dir).sort(), ['.gitignore', 'EXPORT.md', 'PERSONA.md', 'README.md', 'USER.md', 'config', 'exports', 'journal', 'runtime', 'skills', 'state'])
  assert.ok(existsSync(join(dir, 'config', 'config.json')))
  assert.ok(existsSync(join(dir, 'state', 'state.json')))
  assert.equal(existsSync(join(dir, 'view')), false)
})

test('布局迁移：v2 早期的 PROFILE.md 改名为 PERSONA.md，旧的 .gitignore 补上 PERSONA.md', (t) => {
  const { dir, cleanup } = tmp()
  t.after(cleanup)
  const oldIgnore = ['# 派生缓存，可从 journal 重放', 'state/', 'PROFILE.md', 'USER.md', 'EXPORT.md', 'exports/', '*.tmp', ''].join('\n')
  writeFileSync(join(dir, 'PROFILE.md'), '# 旧名档案\n', 'utf8')
  writeFileSync(join(dir, '.gitignore'), oldIgnore, 'utf8')

  const result = migrateLayout(dir)
  assert.ok(result.moved.includes('PROFILE.md → PERSONA.md'))
  assert.equal(readFileSync(join(dir, 'PERSONA.md'), 'utf8'), '# 旧名档案\n')
  assert.equal(existsSync(join(dir, 'PROFILE.md')), false)
  const ignore = readFileSync(join(dir, '.gitignore'), 'utf8')
  assert.match(ignore, /^PERSONA\.md$/m)
  assert.doesNotMatch(ignore, /^PROFILE\.md$/m)
  assert.match(ignore, /^USER\.md$/m)
  assert.equal(result.gitignore, true)

  // 重复执行安全
  const again = migrateLayout(dir)
  assert.deepEqual(again.moved, [])
  assert.equal(again.gitignore, false)

  // 已有 PERSONA.md 时保留目标文件，不动旧文件（和其它迁移冲突策略一致）
  writeFileSync(join(dir, 'PROFILE.md'), '# 冲突旧档案\n', 'utf8')
  writeFileSync(join(dir, 'PERSONA.md'), '# 新档案\n', 'utf8')
  migrateLayout(dir)
  assert.equal(readFileSync(join(dir, 'PERSONA.md'), 'utf8'), '# 新档案\n')
  assert.equal(readFileSync(join(dir, 'PROFILE.md'), 'utf8'), '# 冲突旧档案\n')
})
