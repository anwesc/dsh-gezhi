/**
 * 记忆索引接口：GET 返回分范围视图；POST 只整理指定的一个范围。
 * 和 settings.test.js 一样，不打真实 HTTP，直接拿注册的 handler 用假 req/res 跑。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { MEMORY_INDEX_PATH, installMemoryApi } from '../src/settings.js'

const HOST = '127.0.0.1:1234'
const ORIGIN = `http://${HOST}`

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

function fakeResponse() {
  const response = {
    status: 0,
    body: null,
    writeHead(status) {
      response.status = status
    },
    end(text) {
      response.body = text
    },
    json() {
      return JSON.parse(response.body)
    },
  }
  return response
}

function mount(deps) {
  const routes = new Map()
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ['webServer'])
      callback({
        webServer: {
          register(route) {
            routes.set(route.path, route.handler)
            return () => routes.delete(route.path)
          },
        },
      })
    },
  }
  installMemoryApi(ctx, deps)
  return routes
}

async function call(routes, { method = 'GET', body, origin = ORIGIN } = {}) {
  const response = fakeResponse()
  await routes.get(MEMORY_INDEX_PATH)(fakeRequest({
    method,
    headers: { host: HOST, origin },
    body,
  }), response)
  return response
}

const VIEW = {
  now: 1,
  scopes: [{ key: 'global', scope: 'global', workspace: null, entries: [], pages: 0, candidates: 0, omitted: 0, budget: { lines: 6, chars: 600 } }],
  total: { scopes: 1, pages: 0, lines: 0, candidates: 0, omitted: 0 },
}

test('memory index api: GET 给视图，POST 只把目标范围交给整理函数', async () => {
  const calls = []
  const routes = mount({
    getView: () => VIEW,
    organize: async (target) => {
      calls.push(target)
      return { ok: true, code: 'done', message: '整理好了' }
    },
  })
  assert.ok(routes.has(MEMORY_INDEX_PATH))

  const got = await call(routes)
  assert.equal(got.status, 200)
  assert.deepEqual(got.json(), { ok: true, ...VIEW })

  const workspace = await call(routes, { method: 'POST', body: { action: 'organize', scope: 'workspace', workspace: ' aaaa ' } })
  assert.equal(workspace.status, 200)
  assert.equal(workspace.json().message, '整理好了')
  assert.deepEqual(calls.at(-1), { scope: 'workspace', workspace: 'aaaa' })
  assert.ok(workspace.json().scopes)

  const global = await call(routes, { method: 'POST', body: { action: 'organize', scope: 'global' } })
  assert.equal(global.status, 200)
  assert.deepEqual(calls.at(-1), { scope: 'global', workspace: null })
})

test('memory index api: 参数不合法、来源不信任、方法不支持都拒掉', async () => {
  const routes = mount({ getView: () => VIEW, organize: async () => ({ ok: true, message: 'x' }) })

  assert.equal((await call(routes, { origin: 'http://evil.example' })).status, 403)
  assert.equal((await call(routes, { method: 'PUT' })).status, 405)
  assert.equal((await call(routes, { method: 'POST', body: '{' })).status, 400)
  assert.equal((await call(routes, { method: 'POST', body: { action: 'nope', scope: 'global' } })).status, 400)
  assert.equal((await call(routes, { method: 'POST', body: { action: 'organize', scope: 'workspace' } })).status, 400)
  assert.equal((await call(routes, { method: 'POST', body: { action: 'organize', scope: 'everything' } })).status, 400)
  const missing = await call(routes, { method: 'POST', body: { action: 'organize', scope: 'workspace', workspace: '  ' } })
  assert.equal(missing.status, 400)
  assert.match(missing.json().error, /缺少 workspace/)
})

test('memory index api: 整理结果映射成状态码且始终带回视图', async () => {
  const cases = [
    [{ ok: false, code: 'busy', message: '正在整理' }, 409],
    [{ ok: false, code: 'no-model', message: '没有模型' }, 503],
    [{ ok: false, code: 'invalid', message: '不认识的范围' }, 400],
    [{ ok: false, code: 'empty', message: '没得整理' }, 200],
  ]
  for (const [result, status] of cases) {
    const routes = mount({ getView: () => VIEW, organize: async () => result })
    const response = await call(routes, { method: 'POST', body: { action: 'organize', scope: 'global' } })
    assert.equal(response.status, status, result.code)
    const body = response.json()
    assert.equal(body.ok, false)
    assert.equal(body.code, result.code)
    assert.equal(body.error, result.message)
    assert.equal(body.message, result.message, '没成功时也回一份 message，前端 200 的 empty 才能提示出来')
    assert.ok(body.scopes, '失败时也要带视图，方便前端刷新')
  }

  const noOrganize = mount({ getView: () => VIEW })
  const response = await call(noOrganize, { method: 'POST', body: { action: 'organize', scope: 'global' } })
  assert.equal(response.status, 503)
  assert.equal(response.json().code, 'no-organize')

  const broken = mount({ getView: () => { throw new Error('炸了') } })
  const failed = await call(broken)
  assert.equal(failed.status, 400)
  assert.match(failed.json().error, /炸了/)
})

test('memory index api: set-index 把目标、勾选与 manual 交给回调；空数组默认恢复自动，manual 空数组是清空索引', async () => {
  const calls = []
  const routes = mount({
    getView: () => VIEW,
    organize: async () => ({ ok: true, message: 'x' }),
    setIndex: (target, paths, manual) => calls.push([target, paths, manual]),
  })

  const saved = await call(routes, {
    method: 'POST',
    body: { action: 'set-index', scope: 'workspace', workspace: ' aaaa ', paths: ['notes/a', 'notes/b'], manual: true },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.json().message, '已保存自选索引')
  assert.ok(saved.json().scopes)
  assert.equal(calls.at(-1)[0].scope, 'workspace')
  assert.equal(calls.at(-1)[0].workspace, 'aaaa')
  assert.deepEqual(calls.at(-1)[1], ['notes/a', 'notes/b'])
  assert.equal(calls.at(-1)[2], true)

  const restored = await call(routes, { method: 'POST', body: { action: 'set-index', scope: 'global', paths: [] } })
  assert.equal(restored.status, 200)
  assert.equal(restored.json().message, '已恢复自动挑选')
  assert.equal(calls.at(-1)[0].scope, 'global')
  assert.equal(calls.at(-1)[2], false)

  const emptied = await call(routes, { method: 'POST', body: { action: 'set-index', scope: 'global', paths: [], manual: true } })
  assert.equal(emptied.status, 200)
  assert.match(emptied.json().message, /已清空这个范围的索引/)
  assert.deepEqual(calls.at(-1)[1], [])
  assert.equal(calls.at(-1)[2], true)

  const notArray = await call(routes, { method: 'POST', body: { action: 'set-index', scope: 'global', paths: 'notes/a' } })
  assert.equal(notArray.status, 400)
  assert.match(notArray.json().error, /paths 必须是数组/)

  const missing = mount({ getView: () => VIEW, organize: async () => ({ ok: true, message: 'x' }) })
  const none = await call(missing, { method: 'POST', body: { action: 'set-index', scope: 'global', paths: [] } })
  assert.equal(none.status, 503)
  assert.equal(none.json().code, 'no-index-set')
})

test('memory index api: forget-scope 只接受工作区，并把目标交给回调', async () => {
  const calls = []
  const routes = mount({
    getView: () => VIEW,
    organize: async () => ({ ok: true, message: 'x' }),
    forgetScope: (target) => calls.push(target),
  })

  const global = await call(routes, { method: 'POST', body: { action: 'forget-scope', scope: 'global' } })
  assert.equal(global.status, 400)
  assert.match(global.json().error, /只能删除某个工作区/)
  assert.equal(calls.length, 0)

  const workspace = await call(routes, { method: 'POST', body: { action: 'forget-scope', scope: 'workspace', workspace: 'bbbb' } })
  assert.equal(workspace.status, 200)
  assert.match(workspace.json().message, /已删除这个工作区的记忆/)
  assert.ok(workspace.json().scopes)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].scope, 'workspace')
  assert.equal(calls[0].workspace, 'bbbb')

  const missing = mount({ getView: () => VIEW, organize: async () => ({ ok: true, message: 'x' }) })
  const none = await call(missing, { method: 'POST', body: { action: 'forget-scope', scope: 'workspace', workspace: 'bbbb' } })
  assert.equal(none.status, 503)
  assert.equal(none.json().code, 'no-forget-scope')
})
