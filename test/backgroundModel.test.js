import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import {
  BACKGROUND_MODEL_ROW_ID,
  normalizeModelChoice,
  readBackgroundModelChoice,
  readBackgroundModelState,
  saveBackgroundModelChoice,
} from '../src/wire/backgroundModel.js'
import { BACKGROUND_MODEL_PATH, installBackgroundModelApi } from '../src/settings.js'

function fakeConfigEditor(config = {}) {
  const entry = { options: { id: BACKGROUND_MODEL_ROW_ID, config } }
  const calls = []
  return {
    entry,
    calls,
    entries: () => [entry],
    edit: async (target, change) => {
      const next = change(target.options.config)
      calls.push(next)
      target.options.config = next
    },
  }
}

test('backgroundModel: 归一化模型选择', () => {
  assert.equal(normalizeModelChoice('primary'), 'primary')
  assert.equal(normalizeModelChoice('auxiliary'), 'auxiliary')
  assert.deepEqual(normalizeModelChoice({ provider: ' deepseek-official ', model: 'deepseek-flash' }), { provider: 'deepseek-official', model: 'deepseek-flash' })
  assert.equal(normalizeModelChoice('automatic'), null)
  assert.equal(normalizeModelChoice({ provider: '', model: 'x' }), null)
  assert.equal(normalizeModelChoice({ provider: 'p', model: 'x\u0000y' }), null)
  assert.equal(normalizeModelChoice(null), null)
})

test('backgroundModel: 读取当前选择，缺省按任务默认跟随主模型 + 最低推理强度', () => {
  const ctx = { get: () => fakeConfigEditor({}) }
  const choice = readBackgroundModelChoice(ctx)
  assert.deepEqual(choice.model, 'primary')
  assert.equal(choice.reasoningEffort, null)
  assert.equal(choice.editable, true)
  assert.equal(choice.rowId, BACKGROUND_MODEL_ROW_ID)

  const explicit = readBackgroundModelChoice({ get: () => fakeConfigEditor({ model: { provider: 'p', model: 'm' }, reasoningEffort: 'low' }) })
  assert.deepEqual(explicit.model, { provider: 'p', model: 'm' })
  assert.equal(explicit.reasoningEffort, 'low')
})

test('backgroundModel: 保存走 configEditor.edit，非法路线和推理强度被拒绝', async () => {
  const editor = fakeConfigEditor({})
  const ctx = {
    get(key) {
      if (key === 'configEditor') return editor
      if (key === 'llm') return { isModelInCatalog: async (provider, model) => provider === 'p' && model === 'm' }
      return undefined
    },
  }
  await saveBackgroundModelChoice(ctx, { model: { provider: 'p', model: 'm' }, reasoningEffort: 'high' })
  assert.deepEqual(editor.entry.options.config, { model: { provider: 'p', model: 'm' }, reasoningEffort: 'high' })
  assert.equal(editor.calls.length, 1)

  await saveBackgroundModelChoice(ctx, { model: 'primary' })
  assert.deepEqual(editor.entry.options.config, { model: 'primary' }, '不传推理强度时删掉旧值')
  await saveBackgroundModelChoice(ctx, { model: 'auxiliary', reasoningEffort: '' })
  assert.deepEqual(editor.entry.options.config, { model: 'auxiliary' })

  await assert.rejects(() => saveBackgroundModelChoice(ctx, { model: { provider: 'p', model: 'missing' } }), /不在当前可用列表/)
  await assert.rejects(() => saveBackgroundModelChoice(ctx, { model: 'nonsense' }), /primary \/ auxiliary/)
  await assert.rejects(() => saveBackgroundModelChoice(ctx, { model: 'primary', reasoningEffort: 'x'.repeat(41) }), /推理强度参数不合法/)
  assert.equal(editor.calls.length, 3)
})

test('backgroundModel: 读状态列出提供方/模型/推理等级并预览默认主模型', async () => {
  const editor = fakeConfigEditor({})
  const ctx = {
    get(key) {
      if (key === 'configEditor') return editor
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) }
      if (key === 'llm') {
        return {
          listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
          listModels: async () => [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }],
          resolveModelInfo: async (provider, model) => {
            assert.equal(provider, 'deepseek-official')
            assert.equal(model, 'deepseek-flash')
            return { reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }] } }
          },
        }
      }
      return undefined
    },
  }
  const state = await readBackgroundModelState(ctx)
  assert.equal(state.available, true)
  assert.deepEqual(state.current, { model: 'primary', reasoningEffort: null })
  assert.deepEqual(state.primary, { provider: 'deepseek-official', model: 'deepseek-flash' })
  assert.deepEqual(state.providers, [{
    id: 'deepseek-official', name: 'DeepSeek',
    models: [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }] }],
  }])
  assert.deepEqual(state.efforts, [{ id: 'low', name: '低' }, { id: 'high', name: '高' }])
})

test('backgroundModel: 两种跟随模式分别预览推理强度', async () => {
  const editor = fakeConfigEditor({})
  const auxiliary = { options: { id: 'auxiliary-model', config: { model: { provider: 'p', model: 'small' } } } }
  editor.entries = () => [editor.entry, auxiliary]
  const services = {
    configEditor: editor,
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'big' }) },
    llm: {
      listProviders: () => [{ id: 'p' }],
      listModels: () => [{ id: 'small' }, { id: 'big' }],
      resolveModelInfo: (_, id) => ({ reasoning: { efforts: [{ id: id === 'small' ? 'off' : 'high' }] } }),
    },
  }
  const state = await readBackgroundModelState({ get: key => services[key] })
  assert.equal(state.effortByChoice.primary[0].id, 'high')
  assert.equal(state.effortByChoice.auxiliary[0].id, 'off')
  assert.deepEqual(state.efforts, state.effortByChoice.primary)
})

test('backgroundModel: 没有偏好行或 configEditor 时报告不可用', async () => {
  const ctx = { get: () => undefined }
  const choice = readBackgroundModelChoice(ctx)
  assert.equal(choice.editable, false)
  const state = await readBackgroundModelState(ctx)
  assert.equal(state.available, false)
  assert.deepEqual(state.effortByChoice, { primary: [], auxiliary: [] })
  assert.match(state.reason, /辅助模型偏好行/)
  await assert.rejects(() => saveBackgroundModelChoice(ctx, { model: 'primary' }), /没有可用的模型偏好行/)
})

test('backgroundModel: 接口只认同源，GET 读状态、POST 保存', async () => {
  let route = null
  const ctx = {
    inject(deps, callback) {
      callback({
        webServer: { register(spec) { route = spec; return () => {} } },
        effect(fn) { fn(); return () => {} },
      })
    },
  }
  let saved = null
  assert.equal(installBackgroundModelApi(ctx, {
    read: async () => ({ ok: true, available: true, editable: true, current: { model: 'primary' } }),
    save: async (body) => {
      saved = body
      return { ok: true, available: true, editable: true, current: { model: body.model } }
    },
    log: { warn() {} },
  }), true)
  assert.equal(route.path, BACKGROUND_MODEL_PATH)

  const call = async (method, body, host = '127.0.0.1:54378') => {
    const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    request.method = method
    request.headers = { host }
    const captured = { status: null, body: null }
    const response = {
      writeHead(status) { captured.status = status },
      end(text) { captured.body = JSON.parse(text) },
    }
    await route.handler(request, response)
    return captured
  }

  assert.equal((await call('GET', undefined, 'evil.example')).status, 403)
  const got = await call('GET')
  assert.equal(got.status, 200)
  assert.equal(got.body.available, true)

  const savedResult = await call('POST', { model: 'auxiliary', reasoningEffort: 'low' })
  assert.equal(savedResult.status, 200)
  assert.equal(savedResult.body.saved, true)
  assert.deepEqual(saved, { model: 'auxiliary', reasoningEffort: 'low' })

  assert.equal((await call('DELETE')).status, 405)
  assert.equal(installBackgroundModelApi({}, {}), false)
})
