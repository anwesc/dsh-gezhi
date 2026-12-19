/**
 * 设置保存的分流：可移植设置进仓库 config.json，本机键只进 $DSH_HOME/personality.json；
 * dataDir 改动时把可移植键写进「新目录」的 config.json，重启后从那里读。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { loadConfig } from '../src/config.js'
import { fold } from '../src/replay.js'
import { registerSettingsApis } from '../src/wire/settingsApi.js'

function fakeRequest({ method = 'GET', headers = {}, body } = {}) {
  const request = new EventEmitter()
  request.method = method
  request.headers = headers
  if (body !== undefined) {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    queueMicrotask(() => {
      request.emit('data', Buffer.from(text))
      request.emit('end')
    })
  }
  return request
}

function makeHost() {
  const routes = new Map()
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ['webServer'])
      callback({
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        effect(fn) {
          fn()
        },
      })
    },
    effect(fn) {
      fn()
    },
  }
  return { ctx, routes }
}

function setup(t, { dataDir: initial } = {}) {
  // 测试期间别让真实环境变量影响 loadConfig（reloadConfig 不带 env 参数，读 process.env）
  const oldDirEnv = process.env.DSH_PERSONALITY_DIR
  delete process.env.DSH_PERSONALITY_DIR
  t.after(() => {
    if (oldDirEnv === undefined) delete process.env.DSH_PERSONALITY_DIR
    else process.env.DSH_PERSONALITY_DIR = oldDirEnv
  })

  const home = mkdtempSync(join(tmpdir(), 'personality-routing-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dataDir = initial ?? join(home, 'store')
  mkdirSync(dataDir, { recursive: true })
  const localFile = join(home, 'personality.json')
  writeFileSync(localFile, JSON.stringify({ dataDir, deviceId: 'dev-a' }), 'utf8')
  const inlineConfig = { dshHome: home }
  const cfg = loadConfig(inlineConfig, {})
  const { ctx, routes } = makeHost()
  const saved = []
  const state = fold([]).state
  registerSettingsApis({
    ctx,
    cfg,
    inlineConfig,
    getCurrent: () => ({ state }),
    deviceId: 'dev-a',
    dataDir,
    sessionGate: null,
    findAgent: () => undefined,
    refresh: () => ({ state }),
    record: () => {},
    log: { info() {}, warn() {} },
    onSaved: (patch, files) => saved.push({ patch, files }),
  })
  const put = async (body) => {
    const res = {
      status: 0,
      body: null,
      writeHead(status) {
        res.status = status
      },
      end(text) {
        res.body = text
      },
      json() {
        return JSON.parse(res.body)
      },
    }
    await routes.get('/dsh-personality/config').handler(
      fakeRequest({ method: 'PUT', headers: { host: '127.0.0.1:1' }, body }),
      res,
    )
    return res
  }
  return { home, dataDir, localFile, cfg, saved, put }
}

test('设置保存：本机键写本机文件，可移植键写仓库 config.json，并调用 onSaved', async (t) => {
  const { dataDir, localFile, cfg, saved, put } = setup(t)
  const repoFile = join(dataDir, 'config', 'config.json')

  const res = await put({
    journal: { git: false, remote: 'https://user:token@example/repo.git' },
    prompt: { maxChars: 900 },
  })
  assert.equal(res.status, 200, res.body)
  // 仓库只拿到可移植键；remote（可能带凭据）留在本机
  assert.deepEqual(JSON.parse(readFileSync(repoFile, 'utf8')), { journal: { git: false }, prompt: { maxChars: 900 } })
  const local = JSON.parse(readFileSync(localFile, 'utf8'))
  assert.equal(local.deviceId, 'dev-a')
  assert.equal(local.journal.remote, 'https://user:token@example/repo.git')
  assert.equal(local.journal.git, undefined)
  assert.equal(local.prompt, undefined)
  // 运行中的 cfg 已被 reload 更新
  assert.equal(cfg.journal.git, false)
  assert.equal(cfg.journal.remote, 'https://user:token@example/repo.git')
  assert.equal(cfg.prompt.maxChars, 900)
  // onSaved 拿到的是拆分后的 patch 和两份文件
  assert.equal(saved.length, 1)
  assert.equal(saved[0].patch.prompt.maxChars, 900)
  assert.deepEqual(saved[0].files, [localFile, repoFile])
})

test('设置保存：改 dataDir 时，可移植设置写进新目录，本机只记新路径', async (t) => {
  const { home, dataDir: oldDir, localFile, cfg, saved, put } = setup(t)
  const newDir = join(home, 'nested', 'new-store')
  // 旧仓库里先有一份配置，改动后不应被带到新目录之外
  mkdirSync(oldDir, { recursive: true })
  mkdirSync(join(oldDir, 'config'), { recursive: true })
  writeFileSync(join(oldDir, 'config', 'config.json'), JSON.stringify({ mood: { halfLifeHours: 5 } }), 'utf8')

  const res = await put({ dataDir: newDir, mood: { halfLifeHours: 8 }, journal: { push: true }, deviceId: 'laptop-b' })
  assert.equal(res.status, 200, res.body)

  assert.deepEqual(JSON.parse(readFileSync(join(newDir, 'config', 'config.json'), 'utf8')), {
    mood: { halfLifeHours: 8 },
    journal: { push: true },
  })
  const local = JSON.parse(readFileSync(localFile, 'utf8'))
  assert.equal(local.dataDir, newDir)
  assert.equal(local.deviceId, 'laptop-b')
  assert.equal(local.mood, undefined)
  assert.equal(local.journal, undefined)
  // 旧仓库的 config.json 没被这一笔写动
  assert.deepEqual(JSON.parse(readFileSync(join(oldDir, 'config', 'config.json'), 'utf8')), { mood: { halfLifeHours: 5 } })

  // reload 之后 cfg 指向新目录、读到新配置（重启后模块才会真正用新 dataDir）
  assert.equal(cfg.dataDir, newDir)
  assert.equal(cfg.configFile, join(newDir, 'config', 'config.json'))
  assert.equal(cfg.mood.halfLifeHours, 8)
  assert.equal(cfg.journal.push, true)
  assert.equal(res.json().file, join(newDir, 'config', 'config.json'))
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0].files, [localFile, join(newDir, 'config', 'config.json')])

  // 只改 dataDir、没有其它键：也把新目录的 config.json 建出来，新仓库能立即被识别
  const thirdDir = join(home, 'third-store')
  const onlyDir = await put({ dataDir: thirdDir })
  assert.equal(onlyDir.status, 200)
  assert.equal(existsSync(join(thirdDir, 'config', 'config.json')), true)
  assert.deepEqual(JSON.parse(readFileSync(join(thirdDir, 'config', 'config.json'), 'utf8')), {})
  assert.equal(JSON.parse(readFileSync(localFile, 'utf8')).dataDir, thirdDir)
  assert.equal(cfg.dataDir, thirdDir)
})
