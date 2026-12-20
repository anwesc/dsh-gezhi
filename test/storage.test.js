/**
 * 存储仓库：路径展开、空白回退默认、仓库自述的生成与不覆盖、启动接线。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { DEFAULT_CONFIG, loadConfig } from '../src/config.js'
import { expandPath } from '../src/paths.js'
import { STORAGE_README_NAME, ensureRepoScaffold, skillsReadme, storageReadme } from '../src/scaffold.js'
import { bootstrapData } from '../src/wire/bootstrap.js'

test('paths: 展开 ~、$VAR、${VAR}、%VAR%，未知变量原样保留', () => {
  const home = 'C:\\Users\\tester'
  assert.equal(expandPath('~/persona', { home, env: {} }), 'C:\\Users\\tester/persona')
  assert.equal(expandPath('~\\persona', { home, env: {} }), 'C:\\Users\\tester\\persona')
  assert.equal(expandPath('  $HOME/persona ', { home, env: { HOME: 'D:\\data' } }), 'D:\\data/persona')
  assert.equal(expandPath('${DSH_HOME}/persona', { home, env: { DSH_HOME: 'D:\\dsh' } }), 'D:\\dsh/persona')
  assert.equal(
    expandPath('%USERPROFILE%\\persona', { home, env: { userprofile: 'E:\\Users\\x' } }),
    'E:\\Users\\x\\persona',
    'Windows 环境变量名不区分大小写',
  )
  assert.equal(expandPath('~foo/bar', { home, env: {} }), '~foo/bar', '只展开独立的 ~')
  assert.equal(expandPath('$UNKNOWN/persona', { home, env: {} }), '$UNKNOWN/persona')
  assert.equal(expandPath('   ', { home, env: {} }), '')
  assert.equal(expandPath(null, { home, env: {} }), '')
})

test('config: dataDir 支持环境变量，空白或非字符串回退默认目录', () => {
  const dshHome = mkdtempSync(join(tmpdir(), 'personality-config-'))
  const root = join(dshHome, 'store')
  const env = { DSH_HOME: dshHome, DSH_PERSONALITY_DIR: '', PERSONA_ROOT: root }

  assert.equal(loadConfig({ dataDir: '$PERSONA_ROOT/nested' }, env).dataDir, resolve(root, 'nested'))
  if (process.platform === 'win32') {
    assert.equal(loadConfig({ dataDir: '${PERSONA_ROOT}\\nested' }, env).dataDir, resolve(root, 'nested'))
  }
  assert.equal(loadConfig({ dataDir: '~/store' }, env).dataDir, join(homedir(), 'store'))
  assert.equal(loadConfig({ dataDir: '   ' }, env).dataDir, resolve(DEFAULT_CONFIG.dataDir))
  assert.equal(loadConfig({ dataDir: 123 }, env).dataDir, resolve(DEFAULT_CONFIG.dataDir))
  // 环境变量仍是最优先的覆盖
  assert.equal(
    loadConfig({ dataDir: join(root, 'ignored') }, { ...env, DSH_PERSONALITY_DIR: '$PERSONA_ROOT/from-env' }).dataDir,
    resolve(root, 'from-env'),
  )
})

test('scaffold: 首次生成仓库说明，已有 README 不覆盖', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personality-scaffold-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const readme = join(dir, STORAGE_README_NAME)
  const skillsReadmePath = join(dir, 'skills', 'README.md')

  assert.deepEqual(ensureRepoScaffold(dir).created, [readme, skillsReadmePath])
  const text = readFileSync(readme, 'utf8')
  assert.equal(text, storageReadme())
  assert.match(text, /唯一真源/)
  assert.match(text, /journal\/<设备>\/<YYYY-MM>\.jsonl/)
  assert.match(text, /换位置 \/ 迁移/)
  assert.match(text, /不会自动搬旧数据/)
  assert.match(text, /维护协议：怎么记、怎么忆、怎么忘/)
  assert.match(text, /persona_remember/)
  assert.match(text, /不要直接改 `state\/state\.json`/)
  assert.match(text, /config\/config\.json/)
  assert.match(text, /runtime\/\s+运行计数：distill\.json/)
  assert.match(text, /个人技能（skills\/）/)
  const skillsText = readFileSync(skillsReadmePath, 'utf8')
  assert.equal(skillsText, skillsReadme())
  assert.match(skillsText, /name: weekly-review/)
  assert.match(skillsText, /disable-model-invocation: true/)

  // 第二次不再写，也不报告创建
  assert.deepEqual(ensureRepoScaffold(dir).created, [])

  // 用户改过的两份说明原样保留
  writeFileSync(readme, '# 我自己写的\n', 'utf8')
  writeFileSync(skillsReadmePath, '# 我自己的技能说明\n', 'utf8')
  assert.deepEqual(ensureRepoScaffold(dir).created, [])
  assert.equal(readFileSync(readme, 'utf8'), '# 我自己写的\n')
  assert.equal(readFileSync(skillsReadmePath, 'utf8'), '# 我自己的技能说明\n')
})

test('scaffold: 旧仓库只缺 skills/ 时只补技能脚手架', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personality-scaffold-old-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, STORAGE_README_NAME), '# 旧说明\n', 'utf8')

  assert.deepEqual(ensureRepoScaffold(dir).created, [join(dir, 'skills', 'README.md')])
  assert.equal(readFileSync(join(dir, STORAGE_README_NAME), 'utf8'), '# 旧说明\n')
  assert.equal(readFileSync(join(dir, 'skills', 'README.md'), 'utf8'), skillsReadme())
})

test('bootstrap: 新存储目录启动时生成 README，目录齐备', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'personality-bootstrap-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const dataDir = join(base, 'persona')
  const dshHome = join(base, 'dsh')
  const cfg = { dataDir, dshHome, deviceId: 'test-device', journal: { git: false } }
  const logs = []

  const result = bootstrapData(cfg, { warn: (message) => logs.push(message) })

  assert.equal(result.dataDir, dataDir)
  assert.equal(result.deviceId, 'test-device')
  assert.ok(existsSync(join(dataDir, STORAGE_README_NAME)))
  assert.ok(existsSync(join(dataDir, 'journal')))
  assert.ok(existsSync(join(dataDir, 'config')))
  assert.ok(existsSync(join(dataDir, 'state')))
  assert.ok(existsSync(join(dataDir, 'runtime')))
  assert.equal(existsSync(join(dataDir, 'view')), false)
  assert.ok(existsSync(join(dataDir, 'skills')))
  assert.ok(existsSync(join(dataDir, 'skills', 'README.md')))
  assert.deepEqual(logs, [])
})
