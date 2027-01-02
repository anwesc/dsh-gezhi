import test from 'node:test'
import assert from 'node:assert/strict'
import { completeWithMeta, pickModel } from '../src/wire/consolidate.js'
import {
  BACKGROUND_TASK,
  backgroundModelSlotOf,
  bindBackgroundModelSlot,
  registerBackgroundModelSlot,
} from '../src/wire/modelSlot.js'

test('后台模型槽位：找不到辅助模型包时安静退回原逻辑', () => {
  const ctx = { get: () => undefined }
  assert.equal(backgroundModelSlotOf(ctx), null)
  assert.equal(bindBackgroundModelSlot(ctx, { info() {}, warn() {} }, { load: () => null }), null)
  assert.equal(backgroundModelSlotOf(ctx), null)
})

test('后台模型槽位：宿主有 auxiliaryModel 服务但找不到包时留一条警告', () => {
  const warnings = []
  const ctx = { get: (key) => (key === 'auxiliaryModel' ? {} : undefined) }
  assert.equal(bindBackgroundModelSlot(ctx, { warn: (line) => warnings.push(line) }, { load: () => null }), null)
  assert.match(warnings[0], /找不到 @deepseek-ai\/dsh-auxiliary-model/)
})

test('后台模型槽位：声明默认跟随主模型并取最低推理强度', () => {
  assert.equal(BACKGROUND_TASK.id, 'gezhi-background')
  assert.equal(BACKGROUND_TASK.defaultModel, 'primary')
  assert.equal(BACKGROUND_TASK.defaultEffort, 'lowest')
  assert.ok(BACKGROUND_TASK.label.zh && BACKGROUND_TASK.label.en)
})

test('后台模型槽位：向 auxiliaryModel 声明任务并挂上返回的句柄；失败时退回原逻辑', () => {
  const declared = []
  const fakeSlot = { resolve: async () => ({ route: { provider: 'p', model: 'm' } }) }
  const ctx = {
    get(key) {
      return key === 'auxiliaryModel' ? { list: () => [] } : undefined
    },
  }
  class FakeAuxiliaryModel {
    static bindSlot(innerCtx, task, page) {
      declared.push({ ctx: innerCtx, task, page })
      return fakeSlot
    }
  }
  const logs = []
  const log = { info() {}, warn: (line) => logs.push(line) }
  const bound = bindBackgroundModelSlot(ctx, log, { load: () => FakeAuxiliaryModel })
  assert.equal(bound, fakeSlot)
  assert.equal(backgroundModelSlotOf(ctx), fakeSlot)
  assert.equal(declared.length, 1)
  assert.equal(declared[0].ctx, ctx)
  assert.deepEqual(declared[0].task, BACKGROUND_TASK)
  assert.equal(declared[0].page, undefined, '默认页面是 bundle，模型行显示在插件自己的页签里')

  const brokenCtx = { get: (key) => (key === 'auxiliaryModel' ? {} : undefined) }
  class BrokenAuxiliaryModel {
    static bindSlot() { throw new Error('冲突的声明') }
  }
  assert.equal(bindBackgroundModelSlot(brokenCtx, log, { load: () => BrokenAuxiliaryModel }), null)
  assert.equal(backgroundModelSlotOf(brokenCtx), null)
  assert.match(logs.at(-1), /绑定后台模型槽位失败/)
})

test('后台模型槽位：选中的路由和推理强度真正用在流式调用上', async () => {
  const captured = {}
  const llm = {
    stream: () => { throw new Error('有槽位时不应绕过 prepareCall 直接走 llm.stream') },
    prepareCall: async (config, signal, configure) => {
      captured.prepared = config
      assert.ok(signal instanceof AbortSignal)
      assert.equal(typeof configure, 'function')
      const controls = configure(
        { maxTokens: config.maxTokens, temperature: config.temperature },
        { reasoning: { efforts: [{ id: 'lowest', name: '最低' }, { id: 'high', name: '高' }] } },
      )
      return {
        config: {
          provider: config.provider,
          model: config.model,
          reasoningEffort: controls.reasoningEffort,
          maxTokens: controls.maxTokens,
          temperature: controls.temperature,
        },
        stream: (options) => {
          captured.streamed = options
          return (async function* () {
            yield { type: 'reasoning-delta', text: '想想' }
            yield { type: 'text-delta', text: '{"growth":[]}' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      }
    },
  }
  const ctx = {
    get(key) {
      if (key === 'llm') return llm
      if (key === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'default-provider', model: 'default-model', reasoningEffort: 'high' }) }
      }
      return undefined
    },
  }
  let resolveArgs = null
  const slot = {
    async resolve(primary, signal) {
      resolveArgs = { primary, signal }
      return {
        route: { provider: 'cheap-provider', model: 'cheap-model' },
        configure: (controls) => ({ ...controls, reasoningEffort: 'lowest' }),
      }
    },
  }
  assert.equal(registerBackgroundModelSlot(ctx, slot), slot)
  assert.equal(backgroundModelSlotOf(ctx), slot)
  assert.equal(registerBackgroundModelSlot(ctx, { resolve: 'not a function' }), null, '坏槽位不应登记')

  const agent = {
    model: { current: () => ({ provider: 'session-provider', model: 'session-model', reasoningEffort: 'high' }) },
  }
  const target = pickModel(ctx, agent)
  assert.equal(target.provider, 'session-provider')
  assert.equal(target.model, 'session-model')
  assert.equal(target.slot, slot)

  const meta = await completeWithMeta(target, {
    system: 's', user: 'u', maxTokens: 100, temperature: 0, purpose: 'personality-growth',
  })
  assert.equal(meta.text, '{"growth":[]}')
  assert.equal(meta.reasoningChars, 2)

  assert.equal(resolveArgs.primary.provider, 'session-provider')
  assert.equal(resolveArgs.primary.model, 'session-model')
  assert.ok(resolveArgs.signal instanceof AbortSignal)
  assert.equal(captured.prepared.provider, 'cheap-provider')
  assert.equal(captured.prepared.model, 'cheap-model')
  assert.equal(captured.prepared.maxTokens, 100)
  assert.equal(captured.streamed.provider, 'cheap-provider')
  assert.equal(captured.streamed.model, 'cheap-model')
  assert.equal(captured.streamed.reasoningEffort, 'lowest')
  assert.equal(captured.streamed.purpose, 'personality-growth')
  assert.equal(captured.streamed.system, 's')
  assert.equal(captured.streamed.messages[0].role, 'user')
  assert.equal(captured.streamed.messages[0].content[0].text, 'u')
})

test('后台模型槽位：槽位里的推理强度被模型拒绝时把错误抛给调用方', async () => {
  const ctx = {
    get(key) {
      if (key === 'llm') {
        return {
          stream: () => { throw new Error('不应绕过 prepareCall') },
          prepareCall: async (_config, _signal, configure) => {
            configure({ maxTokens: 100 }, { reasoning: { efforts: [{ id: 'lowest', name: '最低' }] } })
            throw new Error('该模型不支持这个推理强度')
          },
        }
      }
      if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) }
      return undefined
    },
  }
  registerBackgroundModelSlot(ctx, {
    async resolve() {
      return {
        route: { provider: 'cheap-provider', model: 'no-reasoning' },
        configure: (controls) => ({ ...controls, reasoningEffort: 'bogus' }),
      }
    },
  })
  const target = pickModel(ctx)
  await assert.rejects(
    () => completeWithMeta(target, { system: 's', user: 'u', maxTokens: 100, temperature: 0, purpose: 'test' }),
    /该模型不支持这个推理强度/,
  )
})
