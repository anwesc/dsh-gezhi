/**
 * 配置读取：仓库 config.json（可移植）与本机 personality.json（路径/凭据）分层、环境变量、dataDir 展开。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { loadConfig, loadStartupConfig, migrateDefaultDataDir, migratePortableConfig, splitConfig } from '../src/config.js'

const tempHome = () => mkdtempSync(join(tmpdir(), 'personality-config-'))

test('config: 旧 personality.json 仍被兼容读取，但 configFile 指向仓库 config.json', () => {
  const home = tempHome()
  const dataDir = join(home, 'store')
  mkdirSync(dataDir)
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  writeFileSync(join(home, 'personality.json'), JSON.stringify({ debug: true, mood: { halfLifeHours: 3 } }), 'utf8')

  const cfg = loadConfig({}, { DSH_HOME: home, DSH_PERSONALITY_DIR: dataDir })

  assert.equal(cfg.configFile, join(dataDir, 'config', 'config.json'))
  assert.equal(cfg.localConfigFile, join(home, 'personality.json'))
  assert.equal(cfg.debug, true)
  assert.equal(cfg.mood.halfLifeHours, 3)
  // 没写的键仍然是默认值
  assert.equal(cfg.mood.debounceMs, 2000)
})

test('config: DSH_PERSONALITY_CONFIG 指定本机配置文件路径', () => {
  const home = tempHome()
  const dataDir = join(home, 'store')
  mkdirSync(dataDir)
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  const file = join(home, 'custom.json')
  writeFileSync(file, JSON.stringify({ prompt: { maxChars: 500 } }), 'utf8')

  const cfg = loadConfig({}, { DSH_HOME: home, DSH_PERSONALITY_CONFIG: file, DSH_PERSONALITY_DIR: dataDir })

  assert.equal(cfg.configFile, join(dataDir, 'config', 'config.json'))
  assert.equal(cfg.localConfigFile, file)
  assert.equal(cfg.prompt.maxChars, 500)
})

test('config: 仓库 config.json 管可移植设置，本机键只认本机文件，仓库里的本机键被忽略', () => {
  const home = tempHome()
  const dataDir = join(home, 'store')
  mkdirSync(dataDir)
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  writeFileSync(join(home, 'personality.json'), JSON.stringify({
    mood: { halfLifeHours: 3 },
    dataDir: join(home, 'other'),
    deviceId: 'dev-local',
    debug: true,
    journal: { remote: 'https://local.example/repo.git', git: true },
    memory: { embedding: { apiKey: 'sk-local', baseUrl: 'http://local.example' } },
  }), 'utf8')
  writeFileSync(join(dataDir, 'config', 'config.json'), JSON.stringify({
    mood: { halfLifeHours: 9 },
    debug: false,
    dataDir: '/hijack',
    deviceId: 'dev-repo',
    journal: { remote: 'https://repo.example/leak.git', push: false },
    memory: { embedding: { apiKey: 'sk-repo-leak', enabled: true } },
  }), 'utf8')

  const cfg = loadConfig({}, { DSH_HOME: home, DSH_PERSONALITY_DIR: dataDir })

  // 仓库覆盖旧本机里的同名可移植键
  assert.equal(cfg.mood.halfLifeHours, 9)
  assert.equal(cfg.debug, false)
  // 只有本机文件里的值生效；仓库里手写的本机键不生效
  assert.equal(cfg.dataDir, dataDir)
  assert.equal(cfg.deviceId, 'dev-local')
  assert.equal(cfg.journal.remote, 'https://local.example/repo.git')
  assert.equal(cfg.journal.push, false)
  assert.equal(cfg.memory.embedding.apiKey, 'sk-local')
  assert.equal(cfg.memory.embedding.enabled, true)
  // 旧本机文件没被仓库覆盖到的可移植键仍可作为回退
  assert.equal(cfg.journal.git, true)
})

test('config: 行内配置最高，dataDir 支持环境变量与 ~ 展开', () => {
  const home = tempHome()
  const dataDir = join(home, 'store')
  mkdirSync(dataDir)
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  writeFileSync(join(home, 'personality.json'), JSON.stringify({ prompt: { maxChars: 500 }, dataDir }), 'utf8')
  writeFileSync(join(dataDir, 'config', 'config.json'), JSON.stringify({ prompt: { maxChars: 700 }, dataDir: join(home, 'x') }), 'utf8')

  const cfg = loadConfig({ prompt: { maxChars: 900 } }, { DSH_HOME: home })
  assert.equal(cfg.prompt.maxChars, 900)
  assert.equal(cfg.dataDir, dataDir)
  assert.equal(loadConfig({ dataDir: '~/Custom' }, { DSH_HOME: home, DSH_PERSONALITY_DIR: join(home, 'Custom') }).dataDir, join(home, 'Custom'))
  // 全新环境（本机文件里没有 dataDir）才回退到 ~/.gezhi
  assert.equal(loadConfig({}, { DSH_HOME: tempHome() }).dataDir, join(homedir(), '.gezhi'))
})

test('config: DSH_PERSONALITY_DIR 覆盖数据目录', () => {
  const home = tempHome()
  const cfg = loadConfig({}, { DSH_HOME: home, DSH_PERSONALITY_DIR: home })
  assert.equal(cfg.dataDir, home)
})

test('config: splitConfig 把本机键与可移植键拆开，密钥不留在可移植侧', () => {
  const { portable, local } = splitConfig({
    dataDir: '/x', dshHome: '/h', deviceId: 'd',
    debug: true,
    journal: { git: false, remote: 'https://token@example/repo.git' },
    memory: { embedding: { enabled: true, apiKey: 'sk-secret' } },
  })
  assert.deepEqual(local, {
    dataDir: '/x', dshHome: '/h', deviceId: 'd',
    journal: { remote: 'https://token@example/repo.git' },
    memory: { embedding: { apiKey: 'sk-secret' } },
  })
  assert.deepEqual(portable, {
    debug: true,
    journal: { git: false },
    memory: { embedding: { enabled: true } },
  })
})

test('config: migratePortableConfig 搬迁旧设置、保留仓库优先、剥离本机文件里的可移植键', () => {
  const home = tempHome()
  const dataDir = join(home, 'store')
  mkdirSync(dataDir)
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  const localFile = join(home, 'personality.json')
  writeFileSync(localFile, JSON.stringify({
    dataDir,
    deviceId: 'dev-local',
    debug: true,
    mood: { halfLifeHours: 3 },
    journal: { remote: 'https://token@example/repo.git', git: false },
    proactive: { enabled: false },
    memory: { embedding: { apiKey: 'sk-local', enabled: true, baseUrl: 'http://local.example' } },
  }), 'utf8')
  writeFileSync(join(dataDir, 'config', 'config.json'), JSON.stringify({
    mood: { halfLifeHours: 9 },
    proactive: { maxPerSession: 3 },
    dataDir: '/should-be-ignored',
  }), 'utf8')

  const cfg = loadConfig({}, { DSH_HOME: home })
  const result = migratePortableConfig(cfg)
  assert.equal(result.ok, true)
  assert.equal(result.imported, true)
  assert.equal(result.stripped, true)

  const repo = JSON.parse(readFileSync(join(dataDir, 'config', 'config.json'), 'utf8'))
  assert.equal(repo.mood.halfLifeHours, 9, '仓库已有的值优先')
  assert.equal(repo.proactive.maxPerSession, 3)
  assert.equal(repo.proactive.enabled, false, '仓库缺的旧键补进来')
  assert.equal(repo.debug, true)
  assert.equal(repo.journal.git, false)
  assert.equal(repo.journal.remote, undefined, 'remote 绝不进仓库')
  assert.equal(repo.memory.embedding.apiKey, undefined, 'apiKey 绝不进仓库')
  assert.equal(repo.memory.embedding.enabled, true)
  assert.equal(repo.memory.embedding.baseUrl, 'http://local.example')
  assert.equal(repo.dataDir, undefined, '手写进仓库的 dataDir 会被清掉')

  const local = JSON.parse(readFileSync(localFile, 'utf8'))
  assert.equal(local.dataDir, dataDir)
  assert.equal(local.deviceId, 'dev-local')
  assert.equal(local.journal.remote, 'https://token@example/repo.git')
  assert.equal(local.memory.embedding.apiKey, 'sk-local')
  assert.equal(local.mood, undefined)
  assert.equal(local.debug, undefined)
  assert.equal(local.journal.git, undefined)
  assert.equal(local.proactive, undefined)

  // 迁移后重新读取，生效值保持不变
  const after = loadConfig({}, { DSH_HOME: home })
  assert.equal(after.mood.halfLifeHours, 9)
  assert.equal(after.proactive.maxPerSession, 3)
  assert.equal(after.proactive.enabled, false)
  assert.equal(after.journal.remote, 'https://token@example/repo.git')
  assert.equal(after.memory.embedding.apiKey, 'sk-local')
  assert.equal(after.memory.embedding.baseUrl, 'http://local.example')
  assert.equal(after.journal.git, false)

  // 幂等：第二次不再改文件
  const again = migratePortableConfig(after)
  assert.equal(again.ok, true)
  assert.equal(again.imported, false)
  assert.equal(again.changed, false)
  assert.deepEqual(JSON.parse(readFileSync(localFile, 'utf8')), local)
})

test('config: 新仓库启动迁移会把旧本机可移植设置写进 config.json，并留一个空结构', () => {
  const home = tempHome()
  const dataDir = join(home, 'store')
  mkdirSync(dataDir)
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  const localFile = join(home, 'personality.json')
  writeFileSync(localFile, JSON.stringify({ mood: { halfLifeHours: 4 }, dataDir }), 'utf8')

  const cfg = loadConfig({}, { DSH_HOME: home })
  const result = migratePortableConfig(cfg)
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'config', 'config.json'), 'utf8')), { mood: { halfLifeHours: 4 } })
  assert.deepEqual(JSON.parse(readFileSync(localFile, 'utf8')), { dataDir })
})

test('config: 没有旧本机配置也会建空 config.json；坏配置不覆盖任何文件', () => {
  const home = tempHome()
  const dataDir = join(home, 'fresh')
  mkdirSync(dataDir)
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  const cfg = loadConfig({}, { DSH_HOME: home, DSH_PERSONALITY_DIR: dataDir })
  const fresh = migratePortableConfig(cfg)
  assert.equal(fresh.ok, true)
  assert.equal(fresh.changed, true)
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'config', 'config.json'), 'utf8')), {})

  const badDir = join(home, 'bad')
  mkdirSync(badDir)
  const badLocal = join(home, 'bad-local.json')
  const badText = '{ not json'
  writeFileSync(badLocal, badText, 'utf8')
  const bad = migratePortableConfig({ dataDir: badDir, localConfigFile: badLocal })
  assert.equal(bad.ok, false)
  assert.equal(readFileSync(badLocal, 'utf8'), badText)
})

test('config: 默认目录改名迁移只在旧默认存在、新默认不存在且当前目录就是新默认时动手', () => {
  const root = tempHome()
  const legacy = join(root, 'old')
  const next = join(root, 'new')
  mkdirSync(join(legacy, 'config'), { recursive: true })
  writeFileSync(join(legacy, 'config', 'config.json'), JSON.stringify({ name: '格' }), 'utf8')
  writeFileSync(join(legacy, 'journal.txt'), 'keep', 'utf8')

  // 自定义目录、显式指向旧路径：都不搬
  assert.equal(migrateDefaultDataDir({ dataDir: join(root, 'custom') }, { legacyDir: legacy, nextDir: next }), null)
  assert.equal(migrateDefaultDataDir({ dataDir: legacy }, { legacyDir: legacy, nextDir: next }), null)
  assert.ok(existsSync(legacy))

  // 当前 dataDir 就是新默认：整体改名，内容原样，随后 loadConfig 能读到仓库设置
  const moved = migrateDefaultDataDir({ dataDir: next }, { legacyDir: legacy, nextDir: next })
  assert.equal(moved, next)
  assert.ok(!existsSync(legacy))
  assert.equal(readFileSync(join(next, 'journal.txt'), 'utf8'), 'keep')
  assert.deepEqual(JSON.parse(readFileSync(join(next, 'config', 'config.json'), 'utf8')), { name: '格' })
  assert.equal(loadConfig({}, { DSH_HOME: root, DSH_PERSONALITY_DIR: next }).name, '格')

  // 再跑一次是 no-op（旧目录已不在）
  assert.equal(migrateDefaultDataDir({ dataDir: next }, { legacyDir: legacy, nextDir: next }), null)
})

test('config: 目标已存在时默认目录迁移跳过，不覆盖也不合并', () => {
  const root = tempHome()
  const legacy = join(root, 'old')
  const next = join(root, 'new')
  mkdirSync(legacy)
  mkdirSync(next)
  writeFileSync(join(legacy, 'old.txt'), 'old', 'utf8')
  writeFileSync(join(next, 'new.txt'), 'new', 'utf8')

  assert.equal(migrateDefaultDataDir({ dataDir: next }, { legacyDir: legacy, nextDir: next }), null)
  assert.equal(readFileSync(join(legacy, 'old.txt'), 'utf8'), 'old')
  assert.equal(readFileSync(join(next, 'new.txt'), 'utf8'), 'new')
  assert.ok(!existsSync(join(next, 'old.txt')))
})

test('config: 启动迁移成功后会重读新仓库的可移植设置；改名失败回退旧目录且不建空的新目录', () => {
  const root = tempHome()
  const legacy = join(root, 'old')
  const next = join(root, 'new')
  const options = { legacyDir: legacy, nextDir: next }
  const seedLegacy = () => {
    mkdirSync(join(legacy, 'config'), { recursive: true })
    writeFileSync(join(legacy, 'config', 'config.json'), JSON.stringify({ name: '格', userName: '老大' }), 'utf8')
  }
  const env = { DSH_HOME: join(root, 'dsh') }
  seedLegacy()

  const ok = loadStartupConfig({ dataDir: next }, env, options)
  assert.equal(ok.migrated, next)
  assert.equal(ok.error, null)
  assert.equal(ok.cfg.dataDir, next)
  assert.equal(ok.cfg.name, '格')
  assert.equal(ok.cfg.userName, '老大')
  assert.ok(existsSync(join(next, 'config', 'config.json')))
  assert.ok(!existsSync(legacy))

  // 同名旧目录再放一份，模拟改名失败（被占用）：继续读旧仓库，不创建仍为空的新目录
  const root2 = tempHome()
  const legacy2 = join(root2, 'old')
  const next2 = join(root2, 'new')
  mkdirSync(join(legacy2, 'config'), { recursive: true })
  writeFileSync(join(legacy2, 'config', 'config.json'), JSON.stringify({ name: '格' }), 'utf8')
  const failed = loadStartupConfig({ dataDir: next2 }, { DSH_HOME: join(root2, 'dsh') }, {
    legacyDir: legacy2,
    nextDir: next2,
    rename() { const error = new Error('EACCES: permission denied'); error.code = 'EACCES'; throw error },
  })
  assert.ok(failed.error instanceof Error)
  assert.equal(failed.migrated, null)
  assert.equal(failed.cfg.dataDir, legacy2)
  assert.equal(failed.cfg.name, '格')
  assert.ok(!existsSync(next2))
  assert.ok(existsSync(join(legacy2, 'config', 'config.json')))
})
