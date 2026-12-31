import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import apply from '../index.js'
import { appendEvent, makeEvent, scanEvents } from '../src/journal.js'
import { fold } from '../src/replay.js'
import { WORKLOG } from '../src/worklog.js'

/**
 * 假的 cordis ctx：只实现插件实际用到的五样东西。
 * 这个测试的价值是"接缝对不对"——注入块有没有生成、事件有没有写进 journal、
 * 非用户消息会不会被误判、工具能不能单独跑通。
 */
function fakeCtx() {
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    prompt: null,
    prompts: {},
    handlers: new Map(),
    registered: [],
    disposers: [],
    systemPrompt: {
      context(entry) {
        ctx.prompts[entry.name] = entry
        if (entry.name === 'persona') ctx.prompt = entry
        return () => {}
      },
    },
    on(name, handler) {
      ctx.handlers.set(name, handler)
      return () => ctx.handlers.delete(name)
    },
    effect(fn) {
      ctx.disposers.push(fn())
    },
    tools: {
      register(tool) {
        ctx.registered.push(tool)
      },
    },
    commands: {
      register(definition) {
        ctx.commandsRegistered.push(definition)
        return () => {}
      },
    },
    commandsRegistered: [],
    inject(names, callback) {
      if (names.includes('commands')) callback(ctx)
    },
  }
  return ctx
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function setup(t, extra = {}, prepare) {
  const dir = mkdtempSync(join(tmpdir(), 'persona-plugin-'))
  const ctx = fakeCtx()
  prepare?.(ctx)
  apply(ctx, {
    dataDir: dir,
    dshHome: join(dir, '.dsh'),
    deviceId: 'dev-test',
    journal: { git: false },
    mood: { debounceMs: 0 },
    ...extra,
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, ctx }
}

test('plugin: 注册了 prompt 上下文和 session/event 监听', async (t) => {
  const { ctx } = setup(t)
  assert.equal(ctx.prompt.order, 130)
  assert.equal(ctx.prompt.interpolate, false)
  assert.ok(ctx.handlers.has('session/event'))
  await wait(20)
  assert.deepEqual(ctx.registered.map((tool) => tool.name).sort(), [
    'persona_bond',
    'persona_digest',
    'persona_export',
    'persona_forget',
    'persona_grow',
    'persona_growth_review',
    'persona_invalidate',
    'persona_observe',
    'persona_pin',
    'persona_recall',
    'persona_recall_debug',
    'persona_remember',
    'persona_reset',
    'persona_seed',
    'persona_shift',
    'persona_state',
  ])
})

test('plugin: 旧 profile 首次启动迁入 config/config.json，配置里的名字和称呼优先', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-plugin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  appendEvent(dir, 'dev-test', makeEvent('seed', 'dev-test', { name: '阿鱼', userCall: '老板' }, new Date('2026-11-01T10:00:00+08:00')))
  const ctx = fakeCtx()
  apply(ctx, { dataDir: dir, dshHome: join(dir, '.dsh'), deviceId: 'dev-test', journal: { git: false } })
  const file = join(dir, 'config', 'config.json')
  const migrated = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(migrated.name, '阿鱼')
  assert.equal(migrated.userName, '老板')
  assert.match(ctx.prompt.text(), /你叫阿鱼。你称呼对方为「老板」。/)

  writeFileSync(file, JSON.stringify({ ...migrated, name: '配置名', userName: '配置称呼' }), 'utf8')
  const ctx2 = fakeCtx()
  apply(ctx2, { dataDir: dir, dshHome: join(dir, '.dsh2'), deviceId: 'dev-test', journal: { git: false } })
  assert.match(ctx2.prompt.text(), /你叫配置名。你称呼对方为「配置称呼」。/, '已有配置键时不被旧 profile 盖掉')
})

test('plugin: 出生 seed 会把名字和称呼写进可移植配置文件', async (t) => {
  const { ctx, dir } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '小鱼', user_call: '老板' })
  const saved = JSON.parse(readFileSync(join(dir, 'config', 'config.json'), 'utf8'))
  assert.equal(saved.name, '小鱼')
  assert.equal(saved.userName, '老板')
})

test('plugin: 启动时达到门槛自动走近一级，随后重新计时', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'persona-plugin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const old = new Date(Date.now() - 3 * 86400000)
  appendEvent(dir, 'dev-test', makeEvent('seed', 'dev-test', { name: '阿鱼', userCall: '老大' }, old))
  for (let i = 0; i < 20; i += 1) {
    appendEvent(dir, 'dev-test', makeEvent('affect', 'dev-test', { signal: { v: 0.1, e: 0.1, t: 0 }, role: 'user' }, new Date(old.getTime() + 1000 * (i + 1))))
  }

  const ctx = fakeCtx()
  apply(ctx, {
    dataDir: dir,
    dshHome: join(dir, '.dsh'),
    deviceId: 'dev-test',
    journal: { git: false },
  })

  const { events } = scanEvents(dir)
  const auto = events.filter((event) => event.kind === 'bond' && event.auto)
  assert.equal(auto.length, 1)
  assert.equal(auto[0].action, 'up')
  const cached = JSON.parse(readFileSync(join(dir, 'state', 'state.json'), 'utf8'))
  assert.equal(cached.state.bond.level, 1)
  assert.equal(cached.state.stats.userTurns, 20)

  ctx.handlers.get('session/event')(
    { header: { id: 's', cwd: dir } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] } },
  )
  const later = scanEvents(dir).events
  assert.equal(later.filter((event) => event.kind === 'bond' && event.auto).length, 1, '刚升完级，下一轮不应连升')
  assert.equal(fold(later).state.bond.level, 1)
})

async function debugFixture(t, extra) {
  const { ctx, dir } = setup(t, extra)
  const tool = name => ctx.registered.find(item => item.name === name)
  await tool('persona_seed').execute({ name: '阿鱼' })
  const send = (id, content, cwd = '/work/demo') => {
    const session = { header: { id, cwd } }
    ctx.handlers.get('session/event')(session, { type: 'user/message', data: { source: { kind: 'user' }, content } })
    return ctx.prompt.text({ session })
  }
  const inspect = (id, args = {}) => tool('persona_recall_debug').execute(args, { agent: { id } })
  return { ctx, dir, send, inspect }
}

test('交错会话不互认证据，关闭消息记录时仍按调用会话绑定代码依据', async t => {
  const { send, ctx, dir } = await debugFixture(t, { journal: { git: false, recordMessages: false } })
  const call = (id, name, args) => ctx.registered.find(tool => tool.name === name).execute(args, { agent: { id } })
  const evidence = '这次你做得很稳'
  send('a', evidence, join(dir, 'alpha'))
  send('b', '另一个会话', join(dir, 'beta'))
  const args = { key: '协作', value: '认可这次配合', evidence, force: true }
  assert.match(await call('b', 'persona_observe', args), /找不到原话/)
  assert.match(await call('a', 'persona_observe', args), /记下了观察/)
  await call('a', 'persona_remember', { path: 'work/test', title: '约定', content: '默认使用增量索引', basis: 'src/indexer.js', force: true })
  const { events } = scanEvents(dir)
  assert.equal(events.some(event => event.kind === 'message'), false)
  assert.equal(events.find(event => event.path === 'work/test').basis.repo, join(dir, 'alpha'))
  send('a', '切换工作目录', join(dir, 'beta'))
  assert.match(await call('a', 'persona_observe', args), /找不到原话/)
})

test('诊断：区分跳过和零命中，刷新不覆盖上一条，查询不写日志', async t => {
  const { ctx, dir, send, inspect } = await debugFixture(t)
  send('a', '继续')
  assert.match(await inspect('a'), /输入类型：continue[\s\S]*跳过（无有效主题）/)
  send('a', '内置 Harness 如何升级版本')
  assert.match(await inspect('a'), /历史候选：0；字面命中：0/)
  send('a', '可以，继续')
  send('a', '好的')
  ctx.prompt.text({ session: { header: { id: 'a', cwd: '/work/demo' } } })
  const before = scanEvents(dir).events.length
  assert.match(await inspect('a'), /输入类型：ack[\s\S]*跳过（确认语）/)
  const prev = await inspect('a', { previous: true })
  assert.match(prev, /输入类型：continue[\s\S]*主题继承：成功；主题来源：第 2 条/)
  assert.match(prev, /历史候选：0；字面命中：0/)
  assert.doesNotMatch(prev, /Harness|\/work\/demo/)
  assert.equal(scanEvents(dir).events.length, before)
})

test('诊断：仅同目录能指定会话，统计使用过滤后的候选和去重结果', async t => {
  const { send, inspect } = await debugFixture(t)
  send('other', '索引重建需要排队', '/work/other')
  send('a', '索引重建需要排队')
  send('a', '索引重建需要排队')
  const prompt = send('b', '索引重建需要多久')
  assert.match(prompt, /【相关】/)
  const out = await inspect('a', { session_id: 'b' })
  assert.match(out, /历史候选：2；字面命中：2/)
  assert.match(out, /去重过滤：1；选中：1/)
  assert.match(out, /【相关】最终注入：1/)
  assert.doesNotMatch(out, /排队|索引重建/)
  for (const id of ['other', 'unknown', undefined]) {
    assert.match(await inspect(id, { session_id: 'b' }), /没有可见/)
  }
})

test('诊断：选中不等于通过预算裁剪；关闭检索不误报零命中', async t => {
  const { send, inspect } = await debugFixture(t, { prompt: { maxChars: 80 } })
  send('a', '索引重建需要排队')
  assert.doesNotMatch(send('a', '索引重建需要多久'), /【相关】/)
  assert.match(await inspect('a'), /选中：1[\s\S]*【相关】最终注入：0（预算裁剪）/)
  send('a', '继续')
  assert.match(await inspect('a'), /选中：1[\s\S]*跨轮过滤：0[\s\S]*最终注入：0（预算裁剪）/)
  const disabled = await debugFixture(t, { memory: { recallEnabled: false } })
  disabled.send('a', '索引重建')
  assert.match(await disabled.inspect('a'), /跳过（历史召回已关闭）/)
})

test('泛问沿用原主题和去重记录，步骤可补位，具体任务切换主题', async t => {
  const { ctx, send, inspect } = await debugFixture(t)
  const session = { header: { id: 'history', cwd: '/work/demo' } }
  const answer = content => ctx.handlers.get('session/event')(session, {
    type: 'assistant/message', data: { message: { content } },
  })
  answer('索引重建采用增量更新')
  answer('索引重建操作步骤：追加一条消息并检查计数')
  answer('蓝牙测试先确认音频连接')
  const first = send('a', '索引重建原理')
  assert.match(first, /采用增量更新/)
  assert.doesNotMatch(first, /追加一条消息/)
  const follow = send('a', '那接下来 怎么做？')
  assert.match(follow, /追加一条消息/)
  assert.doesNotMatch(follow, /采用增量更新/)
  assert.match(await inspect('a'), /主题继承：成功；主题来源：第 1 条[\s\S]*跨轮过滤：1/)
  assert.doesNotMatch(send('a', '怎么验证？'), /【相关】/)
  assert.match(send('a', '接下来怎么做蓝牙测试？'), /音频连接/)
  assert.match(await inspect('a'), /输入类型：topic[\s\S]*主题来源：第 4 条/)
})

test('连续继承：同轮刷新不丢片段，跨轮只补新内容，明确重问重置去重', async t => {
  const { send, inspect, ctx } = await debugFixture(t, { memory: { recallMaxLines: 1 } })
  const query = '索引重建需要多久'
  send('a', '索引重建需要排队')
  assert.match(send('b', query), /需要排队/)
  const refresh = () => ctx.prompt.text({ session: { header: { id: 'b', cwd: '/work/demo' } } })
  assert.match(refresh(), /需要排队/)
  assert.doesNotMatch(send('b', '继续'), /【相关】/)
  assert.match(await inspect('b'), /跨轮过滤：1[\s\S]*【相关】最终注入：0/)
  assert.doesNotMatch(send('b', '继续下一步'), /【相关】/)
  send('a', '索引重建耗时三秒')
  assert.match(send('b', '可以，继续'), /耗时三秒/)
  assert.match(refresh(), /耗时三秒/)
  assert.doesNotMatch(send('b', '继续'), /【相关】/)
  assert.match(send('b', query), /【相关】/)
})

test('plugin: 出生前注入引导，出生后注入人格与档位', async (t) => {
  const { ctx } = setup(t)
  assert.match(ctx.prompt.text(), /persona_seed/)

  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  const out = await seed.execute({ name: '阿鱼', user_call: '老大' })
  assert.match(out, /记住了/)

  const text = ctx.prompt.text()
  assert.match(text, /你叫阿鱼/)
  assert.match(text, /老大/)
  assert.match(text, /这一档的说话方式/)
})

test('plugin: 用户消息写入 affect 事件并推动心情', async (t) => {
  const { dir, ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })

  const fire = ctx.handlers.get('session/event')
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '谢谢你，真靠谱' }] } })
  await wait(30)

  const { events } = scanEvents(dir)
  const affect = events.filter((event) => event.kind === 'affect')
  assert.equal(affect.length, 1)
  assert.ok(affect[0].signal.v > 0.2)
  assert.ok(affect[0].why.includes('praise'))

  const { state } = fold(events)
  assert.ok(state.mood.v > 0.5, `mood.v=${state.mood.v}`)
  assert.equal(state.stats.userTurns, 1)
})

test('plugin: 注入的来源不算"用户说话"', async (t) => {
  const { dir, ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const fire = ctx.handlers.get('session/event')

  fire({}, { type: 'user/message', data: { source: { kind: 'skill' }, content: [{ type: 'text', text: '谢谢' }] } })
  fire({}, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '谢谢' }] } } })
  await wait(30)

  const { events } = scanEvents(dir)
  assert.equal(events.filter((event) => event.kind === 'affect').length, 0)
})

test('plugin: 道歉/示好自动把疙瘩浇凉，不用调 repair', async (t) => {
  const { dir, ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const bond = ctx.registered.find((tool) => tool.name === 'persona_bond')
  const fire = ctx.handlers.get('session/event')

  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这个方案我推翻了，昨天说的不算' }] } })
  await wait(30)
  const out = await bond.execute({ action: 'rift', why: '方案被推翻', evidence: '这个方案我推翻了', gist: '方案被推翻' })
  assert.match(out, /疙瘩/)

  // 老大道歉 → 自动 mend
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '对不起，这次是我不好，别生气了' }] } })
  await wait(60)

  const { events } = scanEvents(dir)
  const mends = events.filter((event) => event.kind === 'bond' && event.action === 'mend')
  assert.equal(mends.length, 1)
  assert.equal(mends[0].why, 'apology:user')

  const { state } = fold(events)
  assert.ok(state.bond.rift, '一句道歉浇不灭一道中度疙瘩')
  assert.ok(state.bond.rift.heat < 0.6, `heat=${state.bond.rift?.heat}`)

  // 我也道个歉 → 再凉一点（轻一点）
  fire({}, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '抱歉，是我没做好，让你白等了。' }] } } })
  await wait(60)
  const after = fold(scanEvents(dir).events).state
  assert.ok(after.bond.rift.heat < state.bond.rift.heat)
})

test('plugin: 落盘 state/state.json 和根目录 PROFILE.md，工具能读回', async (t) => {
  const { dir, ctx } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼', gender: '女', user_call: '老大' })
  await wait(30)

  assert.ok(existsSync(join(dir, 'state', 'state.json')))
  const profile = readFileSync(join(dir, 'PROFILE.md'), 'utf8')
  assert.match(profile, /# 阿鱼/)

  const state = ctx.registered.find((tool) => tool.name === 'persona_state')
  const text = await state.execute()
  assert.match(text, /名字：阿鱼/)
  assert.match(text, /性格：/)
})

test('plugin: 突变的证据必须是用户真说过的话', async (t) => {
  const { ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼', user_call: '老大' })
  const fire = ctx.handlers.get('session/event')
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这次你做得很稳，我记住了' }] } })
  await wait(20)

  const shift = ctx.registered.find((tool) => tool.name === 'persona_shift')
  assert.match(await shift.execute({ axis: 'warmth', delta: 0.05, evidence: '这句根本没说过的话' }), /找不到原话/)
  assert.match(await shift.execute({ axis: 'warmth', delta: 0.05, evidence: '这次你做得很稳' }), /记下了/)

  const state = ctx.registered.find((tool) => tool.name === 'persona_state')
  assert.match(await state.execute(), /突变：1 次/)
})

test('plugin: 记忆进注入、命中记弱召回、到点提整理', async (t) => {
  const { dir, ctx } = setup(t, {
    memory: { strongThreshold: 0.7, foldBelowStrength: 0.99, foldAfterDays: 0, foldMinGroup: 1, foldEveryTurns: 1 },
  })
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  await ctx.registered.find((tool) => tool.name === 'persona_remember').execute({
    title: '老大爱打游戏',
    content: '下班常打游戏，周末看剧',
    path: 'people/laoda',
    tags: '老大,生活',
  })
  await ctx.registered.find((tool) => tool.name === 'persona_remember').execute({
    title: '我叫阿鱼',
    content: '老大起的名字',
    path: 'people/me',
    tags: '名字',
    salience: 1,
  })

  // salience 1 每轮固定出现
  assert.match(ctx.prompt.text(), /【记忆】/)
  assert.match(ctx.prompt.text(), /我叫阿鱼/)

  const fire = ctx.handlers.get('session/event')
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '老大今天好累' }] } })
  await wait(40)

  const { events } = scanEvents(dir)
  assert.ok(
    events.some((event) => event.kind === 'recall' && event.path === 'people/laoda' && event.via === 'inject'),
    '标签命中应当记一条弱召回',
  )
  const text = ctx.prompt.text()
  assert.match(text, /老大爱打游戏/)
  assert.match(text, /记忆整理/)
})

test('plugin: 用户模型单独一块注入，和人格记忆分开', async (t) => {
  const { ctx } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼', user_call: '老大' })
  const remember = ctx.registered.find((tool) => tool.name === 'persona_remember')
  await remember.execute({ subject: 'user', title: '老大爱打游戏', content: '下班常打游戏', path: 'people/laoda' })

  // 观察必须有原话证据；没说过的话不能拿来当证据
  const fire = ctx.handlers.get('session/event')
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '老大今天又两点睡，还在写代码' }] } })
  await wait(30)
  const observe = ctx.registered.find((tool) => tool.name === 'persona_observe')
  assert.match(await observe.execute({ key: '作息', value: '常熬夜', evidence: '他经常通宵' }), /找不到原话/)
  assert.match(await observe.execute({ key: '作息', value: '常熬夜写代码', evidence: '又两点睡' }), /记下了观察/)
  await wait(30)

  const block = ctx.prompts['about-user']
  assert.ok(block, '应当注册 about-user 注入块')
  assert.equal(block.order, 131)
  assert.match(block.text(), /关于老大/)
  assert.match(block.text(), /作息：常熬夜写代码/)
  assert.match(block.text(), /下班常打游戏/)
  assert.ok(!/【记忆】/.test(block.text()), '用户模型块不该带人格记忆的头')
  assert.ok(!/下班常打游戏/.test(ctx.prompt.text()), '人格块不该带用户模型的内容')
  assert.ok(!/常熬夜写代码/.test(ctx.prompt.text()), '人格块不该带观察')
})

test('plugin: 关于用户还没有观察时，注入提示要求遇到稳定偏好就调用 persona_observe', async (t) => {
  const { ctx } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼', user_call: '老大' })

  const block = ctx.prompts['about-user']
  assert.match(block.text(), /还没有形成关于老大的稳定观察/)
  assert.match(block.text(), /persona_observe/)
  assert.match(block.text(), /evidence 填原话/)

  const fire = ctx.handlers.get('session/event')
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我每天晚上都写代码' }] } })
  await wait(30)
  const observe = ctx.registered.find((tool) => tool.name === 'persona_observe')
  assert.match(await observe.execute({ key: '作息', value: '晚上写代码', evidence: '每天晚上都写代码' }), /记下了观察/)
  await wait(30)
  assert.match(block.text(), /作息：晚上写代码/)
  assert.match(block.text(), /【关于老大】你观察到的事（不是他自己说的）：\n- 作息：晚上写代码/, '只有观察、没有用户记忆页时也要有自己的标题')
  assert.ok(!/还没有形成关于老大的稳定观察/.test(block.text()), '写入观察后不再显示空态提示')
})

test('plugin: 用户说「以后都这样」时，下一轮注入轻提一句，且只提一次', async (t) => {
  const { ctx } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼', user_call: '老大' })

  const fire = ctx.handlers.get('session/event')
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '以后周末别给我排活' }] } })
  await wait(30)
  const nudged = ctx.prompt.text()
  assert.match(nudged, /【记忆】这句像/)
  assert.match(nudged, /闲聊，不用记/)

  // 同类信号本会话只提一次
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '以后也别喊我早起' }] } })
  await wait(30)
  assert.ok(!/【记忆】这句像/.test(ctx.prompt.text()))

  // 换一类信号还能提（这里冷却时间很短，避免测试等太久）
  fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我不喜欢太长的回复' }] } })
  await wait(30)
  assert.ok(!/【记忆】这句像/.test(ctx.prompt.text()), '冷却中不该重复提')
})

test('plugin: 说出偏好时自动记一条低置信度观察，不打扰对话', async (t) => {
  const { dir, ctx } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼', user_call: '老大' })
  const fire = ctx.handlers.get('session/event')
  const say = (text) => fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })

  say('我不喜欢太长的回复')
  await wait(25)
  let { events } = scanEvents(dir)
  let auto = events.filter((event) => event.kind === 'observation')
  assert.equal(auto.length, 1)
  assert.equal(auto[0].key, '偏好')
  assert.equal(auto[0].confidence, 0.35)
  assert.equal(auto[0].evidence, '我不喜欢太长的回复')
  assert.equal(auto[0].why, 'auto')

  say('我不喜欢被追问细节')
  await wait(25)
  ;({ events } = scanEvents(dir))
  auto = events.filter((event) => event.kind === 'observation')
  assert.equal(auto.length, 2)
  assert.equal(auto[1].evidence, '我不喜欢被追问细节')

  // 同样的原话再说不重复写
  say('我不喜欢被追问细节')
  await wait(25)
  ;({ events } = scanEvents(dir))
  assert.equal(events.filter((event) => event.kind === 'observation').length, 2)

  // 自动写的内容会进用户模型，并且可以删
  const block = ctx.prompts['about-user']
  assert.match(block.text(), /偏好：我不喜欢被追问细节/)
})

test('plugin: 同类话里带密钥时，自动草稿不写', async (t) => {
  const { dir, ctx } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼', user_call: '老大' })
  const fire = ctx.handlers.get('session/event')
  const say = (text) => fire({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })

  say('以后用 sk-abcdefgh12345678 这个 key')
  say('我不喜欢这个 password: hunter2')
  await wait(40)
  const { events } = scanEvents(dir)
  assert.ok(!events.some((event) => event.kind === 'observation'), '敏感信息不该落进 journal')
})

test('plugin: /personality proactive on|off 只影响当前会话，落盘可查', async (t) => {
  const { dir, ctx } = setup(t)
  const command = ctx.commandsRegistered.find((item) => item.name === 'personality')
  assert.ok(command, '应注册 /personality 命令')
  const agent = { id: 'session-abc' }

  const status0 = command.handler({ agent, rawInput: 'status' })
  assert.equal(status0.kind, 'success')
  assert.match(status0.text, /主动开口：开/)
  assert.match(status0.text, /默认/)

  const off = command.handler({ agent, rawInput: 'proactive off' })
  assert.match(off.text, /已关闭/)
  const saved = JSON.parse(readFileSync(join(dir, '.dsh', 'personality-sessions.json'), 'utf8'))
  assert.equal(saved.sessions['session-abc'].proactive, false)

  const status1 = command.handler({ agent, rawInput: '' })
  assert.match(status1.text, /主动开口：关/)
  assert.match(status1.text, /显式关/)

  const other = command.handler({ agent: { id: 'session-other' }, rawInput: 'status' })
  assert.match(other.text, /主动开口：开/, '别的会话不受影响')

  const cleared = command.handler({ agent, rawInput: 'clear' })
  assert.match(cleared.text, /回到全局默认/)
  assert.match(command.handler({ agent, rawInput: 'nonsense' }).text, /用法/)
})

test('plugin: seed 只有一次，reset 要 confirm', async (t) => {
  const { ctx } = setup(t)
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼' })
  const again = await seed.execute({ name: '阿猫' })
  assert.match(again, /已经出生过了/)

  const reset = ctx.registered.find((tool) => tool.name === 'persona_reset')
  assert.match(await reset.execute({ scope: 'all', confirm: false }), /没有执行/)
  assert.match(await reset.execute({ scope: 'all', confirm: true }), /已重置/)
  assert.match(ctx.prompt.text(), /persona_seed/)
})

test('plugin: 增量应用与全量重放结果一致（写事件不用整份重放）', async (t) => {
  const { dir, ctx } = setup(t)
  const tool = (name) => ctx.registered.find((item) => item.name === name)

  await tool('persona_seed').execute({ name: '阿鱼', user_call: '老大' })
  await tool('persona_remember').execute({ title: '约定', content: '周六一起打游戏', path: 'events/plan', tags: '约定' })
  await tool('persona_remember').execute({ subject: 'user', title: '作息', content: '常熬夜', path: 'people/late' })
  await tool('persona_observe').execute({ key: '作息', value: '常熬夜写代码', evidence: '又两点睡' })
  ctx.handlers.get('session/event')({}, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这把我配合得很好' }] } })
  await tool('persona_bond').execute({ action: 'up', why: '配合得好', evidence: '配合得很好' })
  await wait(30)

  const { events } = scanEvents(dir)
  const { state: replay } = fold(events)

  // 插件内存里的状态（增量 apply）应该和从头重放一模一样
  assert.match(ctx.prompt.text(), /阿鱼/)
  const cached = JSON.parse(readFileSync(join(dir, 'state', 'state.json'), 'utf8'))
  assert.equal(cached.meta.journal.count, events.length)
  assert.deepEqual(cached.state.pages, replay.pages)
  assert.deepEqual(cached.state.observations, replay.observations)
  assert.equal(cached.state.bond.level, replay.bond.level)
})

test('plugin: 全量记录对话，敏感内容只留占位', async (t) => {
  const { dir, ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const fire = ctx.handlers.get('session/event')

  fire({ id: 's1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '以后周末别排活' }] } })
  fire({ id: 's1' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好，记下了' }] } } })
  fire({ id: 's2' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我的 key 是 sk-abcdefgh12345678' }] } })
  await wait(40)

  const { events } = scanEvents(dir)
  const messages = events.filter((event) => event.kind === 'message')
  assert.equal(messages.length, 3)
  assert.equal(messages[0].role, 'user')
  assert.equal(messages[0].text, '以后周末别排活')
  assert.equal(messages[0].session, 's1')
  assert.equal(messages[1].role, 'assistant')
  assert.match(messages[2].text, /已过滤/)
  assert.ok(!JSON.stringify(events).includes('sk-abcdefgh12345678'))

  // 消息不进 state/state.json，只给索引读
  const cached = JSON.parse(readFileSync(join(dir, 'state', 'state.json'), 'utf8'))
  assert.equal(cached.state.pages && Object.keys(cached.state.pages).length, 0)
  assert.ok(!('messages' in cached.state))
})

test('plugin: 提到以前说过的事时，召回相关片段进注入', async (t) => {
  const { ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const fire = ctx.handlers.get('session/event')

  fire({ id: 's1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记忆图谱改成三栏布局，左边目录右边内容' }] } })
  await wait(20)
  fire({ id: 's1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记忆图谱三栏布局现在怎么样' }] } })
  await wait(20)

  const text = ctx.prompts.persona.text({ session: { id: 's1' } })
  assert.match(text, /【相关】/)
  assert.match(text, /三栏布局/)
  assert.doesNotMatch(text, /现在怎么样/)
})

test('plugin: 同目录跨会话召回，异目录同名项目排除', async (t) => {
  const { ctx } = setup(t)
  await ctx.registered.find(tool => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const send = (id, cwd, content) => {
    const session = { header: { id, cwd } }
    ctx.handlers.get('session/event')(session, { type: 'user/message', data: { source: { kind: 'user' }, content } })
    return ctx.prompt.text({ session })
  }
  send('a', 'D:/work/sdk/', '图谱布局采用蓝色')
  assert.doesNotMatch(send('b', 'D:/other/sdk', '图谱布局采用橙色'), /【相关】/)
  const text = send('c', 'd:\\WORK\\sdk', '图谱布局采用什么颜色')
  assert.match(text, /【相关】[^]*蓝色/)
  assert.doesNotMatch(text, /橙色/)
})

test('plugin: 首句不召回自身，交错会话独立保留查询和提醒', async (t) => {
  const { ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const send = (id, content) => ctx.handlers.get('session/event')({ id }, { type: 'user/message', data: { source: { kind: 'user' }, content } })
  const prompt = (id) => ctx.prompt.text({ session: { header: { id } } })
  send('a', '记忆图谱改成三栏布局')
  assert.doesNotMatch(prompt('a'), /【相关】/)
  send('a', '记忆图谱改成三栏布局')
  send('b', '以后周末别给我排活')
  const a = prompt('a')
  assert.equal(a.match(/记忆图谱改成三栏布局/g)?.length, 1)
  assert.doesNotMatch(a, /这句像/)
  assert.match(prompt('b'), /这句像/)
  assert.doesNotMatch(ctx.prompt.text(), /【相关】/)
})


test('plugin: 一轮里动过手，回合结束自动留一条工作记录', async (t) => {
  const agentHandlers = new Map()
  const agent = {
    id: 'agent-1',
    status: 'idle',
    session: { header: { cwd: 'D:/01_Code/github/dsh-personality' } },
    inbox: { nextStep: [] },
    followup() {},
    ctx: {
      on(name, handler) {
        if (!agentHandlers.has(name)) agentHandlers.set(name, [])
        agentHandlers.get(name).push(handler)
        return () => {
          const list = agentHandlers.get(name) ?? []
          const index = list.indexOf(handler)
          if (index >= 0) list.splice(index, 1)
        }
      },
      effect(fn) {
        agentDisposers.push(fn())
      },
    },
  }
  const agentDisposers = []
  t.after(() => {
    for (const dispose of agentDisposers) dispose?.()
  })

  const { dir, ctx } = setup(t, { worklog: { enabled: true, minActions: 1 } }, (fake) => {
    fake.agents = { list: () => [agent], roots: () => [agent], get: (id) => (id === agent.id ? agent : undefined) }
  })
  ctx.handlers.get('agent/created')({ agent })

  const call = (name, args) => {
    for (const handler of agentHandlers.get('tools/result') ?? []) {
      handler({ name, arguments: args, agent: { id: agent.id } })
    }
  }
  call('read', { file_path: 'x.md' }) // 只读不算
  call('write', { file_path: 'D:/x/src/a.js' })
  call('ops_bash', { command: 'npm test' })
  call('persona_remember', { title: 'x' }) // 记忆类工具不算

  const stop = () => {
    for (const handler of agentHandlers.get('agent/turn-stopping') ?? []) handler()
  }
  stop()
  await wait(40)

  const appendsOf = (dirPath) => scanEvents(dirPath).events.filter((event) => event.kind === 'worklog-append')
  let appends = appendsOf(dir)
  assert.equal(appends.length, 1)
  const path = appends[0].path
  // 新路径按工作区 id 带 8 位后缀，同名目录的不同仓库不会互相追加
  assert.match(path, /^worklog\/\d{4}-\d{2}-\d{2}\/dsh-personality-[0-9a-f]{8}$/)
  assert.equal(appends[0].scope, 'workspace')
  assert.ok(appends[0].workspace)
  assert.match(appends[0].append, /改 a\.js/)
  assert.match(appends[0].append, /跑 npm test/)
  assert.ok(!appends[0].append.includes('x.md'))
  assert.deepEqual(appends[0].tags, ['工作记录'])
  assert.equal(appends[0].salience, 3)
  assert.deepEqual(appends[0].limits, {
    maxContentChars: WORKLOG.maxContentChars,
    keepChars: WORKLOG.keepChars,
  })
  let state = JSON.parse(readFileSync(join(dir, 'state', 'state.json'), 'utf8')).state
  assert.match(state.pages[path].content, /改 a\.js/)
  assert.match(state.pages[path].content, /跑 npm test/)

  // 同一轮再动一次手：再记一条增量，正文由重放叠成完整页，而不是重抄 before 的全文
  call('edit', { file_path: 'D:/x/src/b.js' })
  stop()
  await wait(40)
  appends = appendsOf(dir)
  assert.equal(appends.length, 2)
  assert.equal(appends[1].path, path)
  assert.match(appends[1].append, /改 b\.js/)
  assert.ok(!appends[1].append.includes('改 a.js'), '增量事件不应重抄上一轮的正文')
  state = JSON.parse(readFileSync(join(dir, 'state', 'state.json'), 'utf8')).state
  assert.equal(state.pages[path].content, `${appends[0].append}\n${appends[1].append}`)

  // 删掉之后，再干活不会把它复活
  const forget = ctx.registered.find((tool) => tool.name === 'persona_forget')
  await forget.execute({ path, why: '不想要工作记录' })
  call('write', { file_path: 'D:/x/src/c.js' })
  stop()
  await wait(40)
  assert.equal(appendsOf(dir).length, 2) // 删掉的页不再长长

  state = JSON.parse(readFileSync(join(dir, 'state', 'state.json'), 'utf8')).state
  const page = state.pages[path]
  assert.ok(page.forgottenAt, '删掉的页不该被新动作复活')
})

test('plugin: 回合结束把攒下的对话收成一段情节', async (t) => {
  const agentHandlers = new Map()
  const agentDisposers = []
  const agent = {
    id: 'agent-epi',
    status: 'idle',
    session: { header: { cwd: 'D:/x' } },
    inbox: { nextStep: [] },
    followup() {},
    ctx: {
      on(name, handler) {
        if (!agentHandlers.has(name)) agentHandlers.set(name, [])
        agentHandlers.get(name).push(handler)
        return () => {
          const list = agentHandlers.get(name) ?? []
          const index = list.indexOf(handler)
          if (index >= 0) list.splice(index, 1)
        }
      },
      effect(fn) {
        agentDisposers.push(fn())
      },
    },
  }
  t.after(() => {
    for (const dispose of agentDisposers) dispose?.()
  })

  // gap 设 0、minMessages 设 1：一条消息就够一段，回合结束立刻收口
  const { dir, ctx } = setup(t, { episode: { gapMinutes: 0, minMessages: 1 } }, (fake) => {
    fake.agents = { list: () => [agent], roots: () => [agent], get: (id) => (id === agent.id ? agent : undefined) }
  })
  ctx.handlers.get('agent/created')({ agent })
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })

  const fire = ctx.handlers.get('session/event')
  fire({ id: 's-epi' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把记忆索引按强度排一下' }] } })
  await wait(20)
  for (const handler of agentHandlers.get('agent/turn-stopping') ?? []) handler()
  await wait(40)

  const { events } = scanEvents(dir)
  const episodes = events.filter((event) => event.kind === 'episode')
  assert.equal(episodes.length, 1)
  assert.match(episodes[0].title, /记忆索引/)
  assert.equal(episodes[0].turns, 1)
  assert.equal(episodes[0].messageIds.length, 1)

  const { state } = fold(events)
  assert.equal(Object.keys(state.episodes).length, 1)
  assert.match(Object.values(state.episodes)[0].title, /记忆索引/)
})

async function episodeRecallFixture(t, recallEnabled) {
  const agent = {
    id: 'agent-epi-recall',
    session: { id: 's-epi-recall', header: { id: 's-epi-recall' } },
    ctx: { on: () => () => {}, effect: () => () => {} },
  }
  const agentHandlers = new Map()
  agent.ctx = {
    on(name, handler) {
      const list = agentHandlers.get(name) ?? []
      list.push(handler)
      agentHandlers.set(name, list)
      return () => {}
    },
    effect(fn) {
      fn()
    },
  }
  const agentDisposers = []
  t.after(() => {
    for (const dispose of agentDisposers) dispose?.()
  })

  const { ctx } = setup(t, { memory: { recallEnabled }, episode: { gapMinutes: 0, minMessages: 1 } }, (fake) => {
    fake.agents = { list: () => [agent], roots: () => [agent], get: (id) => (id === agent.id ? agent : undefined) }
  })
  ctx.handlers.get('agent/created')({ agent })
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })

  const fire = ctx.handlers.get('session/event')
  fire({ id: 's-epi-recall' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '情节层怎么切段' }] } })
  await wait(20)
  for (const handler of agentHandlers.get('agent/turn-stopping') ?? []) handler()
  await wait(40)

  // 第二句换了说法但聊的是同一件事。
  fire({ id: 's-epi-recall' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '情节层的切段逻辑还要改' }] } })
  await wait(20)
  const prompt = () => ctx.prompts.persona.text({ session: agent.session })
  const inspect = () => ctx.registered.find(tool => tool.name === 'persona_recall_debug').execute({}, { agent: { id: agent.session.id } })
  return { prompt, inspect, next: () => fire(agent.session, { type: 'user/message', data: { source: { kind: 'user' }, content: '继续' } }) }
}

test('同一片段在相关和上次都命中时只注入历史，诊断不误报预算裁剪', async t => {
  const { prompt, inspect } = await episodeRecallFixture(t, true)
  const text = prompt()
  assert.match(text, /【相关】/)
  assert.equal(text.match(/情节层怎么切段/g)?.length, 1)
  assert.doesNotMatch(text, /【上次】/)
  const debug = await inspect()
  assert.match(debug, /跨渠道过滤：1/)
  assert.match(debug, /情节命中：1；最终注入：0/)
  assert.doesNotMatch(debug, /预算裁剪/)
})

test('关闭历史检索时仍有「上次」，连续继承不重复显示旧情节', async t => {
  const { prompt, inspect, next } = await episodeRecallFixture(t, false)
  const text = prompt()
  assert.match(text, /【上次】/)
  assert.match(text, /情节层怎么切段/)
  next()
  assert.doesNotMatch(prompt(), /情节层怎么切段/)
  assert.match(await inspect(), /跨轮过滤：1/)
})

test('plugin: 索引满了，不调模型也会把同标签的页合成摘要', async (t) => {
  const agentHandlers = new Map()
  const agentDisposers = []
  const agent = {
    id: 'agent-defrag',
    status: 'idle',
    session: { header: { cwd: 'D:/x' } },
    inbox: { nextStep: [] },
    followup() {},
    ctx: {
      on(name, handler) {
        if (!agentHandlers.has(name)) agentHandlers.set(name, [])
        agentHandlers.get(name).push(handler)
        return () => {}
      },
      effect(fn) {
        agentDisposers.push(fn())
      },
    },
  }
  t.after(() => {
    for (const dispose of agentDisposers) dispose?.()
  })

  const { dir, ctx } = setup(
    t,
    { memory: { indexMaxChars: 1, globalMaxChars: 1, strongThreshold: 0.5, hideBelow: 0, foldMinGroup: 2 }, distill: { enabled: false } },
    (fake) => {
      fake.agents = { list: () => [agent], roots: () => [agent], get: (id) => (id === agent.id ? agent : undefined) }
    },
  )
  ctx.handlers.get('agent/created')({ agent })
  const remember = ctx.registered.find((tool) => tool.name === 'persona_remember')
  await remember.execute({ path: 'projects/one', title: '项目一', content: '第一个项目的细节', tags: '项目' })
  await remember.execute({ path: 'projects/two', title: '项目二', content: '第二个项目的细节', tags: '项目' })
  await remember.execute({ path: 'projects/three', title: '项目三', content: '第三个项目的细节', tags: '项目' })

  for (const handler of agentHandlers.get('agent/turn-stopping') ?? []) handler()
  await wait(40)

  const folds = scanEvents(dir).events.filter((event) => event.kind === 'fold')
  assert.equal(folds.length, 1)
  assert.equal(folds[0].why, 'auto-queue')
  assert.ok(folds[0].from.length >= 2)
})

test('plugin: 安静下来后，自动把冷记忆压成一条摘要', async (t) => {
  const agentHandlers = new Map()
  const agent = {
    id: 'agent-distill',
    status: 'idle',
    session: { header: { cwd: 'D:/01_Code/github/dsh-personality' } },
    inbox: { nextStep: [] },
    followup() {},
    ctx: {
      on(name, handler) {
        if (!agentHandlers.has(name)) agentHandlers.set(name, [])
        agentHandlers.get(name).push(handler)
        return () => {}
      },
      effect(fn) {
        agentDisposers.push(fn())
      },
    },
  }
  const agentDisposers = []
  t.after(() => {
    for (const dispose of agentDisposers) dispose?.()
  })

  const prompts = []
  const { dir, ctx } = setup(
    t,
    { distill: { enabled: true, idleMinutes: 0.001, minCandidates: 2, minAgeDays: 0, maxStrength: 1, maxPerDay: 2 } },
    (fake) => {
      fake.agents = { list: () => [agent], roots: () => [agent], get: (id) => (id === agent.id ? agent : undefined) }
      fake.get = (key) => {
        if (key === 'llm') {
          return {
            stream: (options) => {
              prompts.push(options)
              return (async function* () {
                yield { type: 'text-delta', index: 0, text: '- 老大更喜欢先看结论\n' }
                yield { type: 'text-delta', index: 0, text: '- 提交偏好是一笔合成' }
              })()
            },
          }
        }
        if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
        return undefined
      }
    },
  )
  ctx.handlers.get('agent/created')({ agent })

  const remember = (path, title) =>
    ctx.registered.find((tool) => tool.name === 'persona_remember').execute({ path, title, content: `${title} 的细节` })
  await remember('pref/one', '先看结论')
  await remember('pref/two', '提交一笔合成')

  for (const handler of agentHandlers.get('agent/turn-stopping') ?? []) handler()
  await wait(200)

  const folds = scanEvents(dir).events.filter((event) => event.kind === 'fold')
  assert.equal(folds.length, 1)
  assert.match(folds[0].into, /^digest\//)
  assert.equal(folds[0].from.length, 2)
  assert.match(folds[0].content, /先看结论/)
  assert.equal(folds[0].source, 'digest')
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].provider, 'fake')

  // 摘要页顶掉原条目：索引里不再单独出现
  const { state } = fold(scanEvents(dir).events)
  assert.equal(state.pages['pref/one'].supersededBy, folds[0].into)
  assert.equal(state.pages[folds[0].into].kind, 'fold')
})


test('plugin: 写入门控拦下一次性的事，force 可以强记', async (t) => {
  const { ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const remember = ctx.registered.find((tool) => tool.name === 'persona_remember')
  assert.match(await remember.execute({ title: '列表页', content: '今天把列表页改完了', path: 'work/list' }), /没有记：这是一次性的事/)
  assert.match(await remember.execute({ title: '列表页', content: '今天把列表页改完了', path: 'work/list', force: true }), /记下了/)
  assert.match(await remember.execute({ title: '发版', content: '以后每次发版都先跑 btctl 预检', path: 'work/release' }), /记下了/)
})


test('plugin: 失效标记——不再进索引，召回还能翻到', async (t) => {
  const { ctx } = setup(t)
  await ctx.registered.find((tool) => tool.name === 'persona_seed').execute({ name: '阿鱼' })
  const remember = ctx.registered.find((tool) => tool.name === 'persona_remember')
  await remember.execute({ title: '发版流程', content: '发版用 dsh plugin update 推上去', path: 'work/release' })
  assert.match(ctx.prompt.text(), /work\/release/)
  const invalidate = ctx.registered.find((tool) => tool.name === 'persona_invalidate')
  assert.match(await invalidate.execute({ path: 'work/release', why: '改成手动打 tag 发版' }), /标成失效/)
  assert.match(await invalidate.execute({ path: 'work/release' }), /已经标过/)
  assert.doesNotMatch(ctx.prompt.text(), /work\/release/)
  const recall = ctx.registered.find((tool) => tool.name === 'persona_recall')
  assert.match(await recall.execute({ path: 'work/release' }), /已失效：改成手动打 tag 发版/)
  assert.match(await recall.execute({ path: 'nope/none' }), /没有/)
})

test('plugin: 依据变了，自己核对、自己判死', async (t) => {
  const agentHandlers = new Map()
  const agent = {
    id: 'agent-basis',
    status: 'idle',
    session: { header: { cwd: 'D:/01_Code/github/dsh-personality' } },
    inbox: { nextStep: [] },
    followup() {},
    ctx: {
      on(name, handler) {
        if (!agentHandlers.has(name)) agentHandlers.set(name, [])
        agentHandlers.get(name).push(handler)
        return () => {}
      },
      effect(fn) {
        agentDisposers.push(fn())
      },
    },
  }
  const agentDisposers = []
  t.after(() => {
    for (const dispose of agentDisposers) dispose?.()
  })

  const prompts = []
  const { dir, ctx } = setup(
    t,
    { basis: { enabled: true, checkMinutes: 0.001, maxReviews: 1, minAgeMinutes: 0 } },
    (fake) => {
      fake.agents = { list: () => [agent], roots: () => [agent], get: (id) => (id === agent.id ? agent : undefined) }
      fake.get = (key) => {
        if (key === 'llm') {
          return {
            stream: (options) => {
              prompts.push(options)
              return (async function* () {
                yield { type: 'text-delta', index: 0, text: 'drop: 改成手动打 tag 发版了' }
              })()
            },
          }
        }
        if (key === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) }
        return undefined
      }
    },
  )
  ctx.handlers.get('agent/created')({ agent })

  // 造一个「依据」：文件在，但内容在记录之后被改过
  const repoDir = mkdtempSync(join(tmpdir(), 'personality-basis-repo-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  const source = join(repoDir, 'release.py')
  writeFileSync(source, 'def release():\n    pass\n', 'utf8')
  const future = new Date(Date.now() + 60_000)
  utimesSync(source, future, future)

  const remember = ctx.registered.find((tool) => tool.name === 'persona_remember')
  await remember.execute({
    path: 'work/release',
    title: '发版要打 tag',
    content: '发版脚本会自己推 tag',
    basis: source,
  })

  for (const handler of agentHandlers.get('agent/turn-stopping') ?? []) handler()
  await wait(300)

  const events = scanEvents(dir).events
  assert.equal(events.filter((event) => event.kind === 'basis-check').length, 1, '只写一条状态变化')
  assert.equal(events.filter((event) => event.kind === 'invalidate').length, 1, '模型判死，自动标失效')
  assert.match(prompts[0]?.messages?.[0]?.content?.[0]?.text ?? '', /发版要打 tag/)

  const { state } = fold(events)
  assert.ok(state.pages['work/release'].invalidAt, '页被标了失效')
  assert.match(state.pages['work/release'].invalidWhy, /改成手动打 tag 发版/)
})

test('plugin: 热重载时已存在的会话也补挂主动开口守卫', async (t) => {
  const agentHandlers = new Map()
  const agentDisposers = []
  const followups = []
  const agent = {
    id: 'agent-existing',
    status: 'idle',
    session: { header: { cwd: 'D:/x' } },
    inbox: { nextStep: [] },
    followup(message) { followups.push(message) },
    ctx: {
      on(name, handler) {
        if (!agentHandlers.has(name)) agentHandlers.set(name, [])
        agentHandlers.get(name).push(handler)
        return () => {
          const list = agentHandlers.get(name) ?? []
          const index = list.indexOf(handler)
          if (index >= 0) list.splice(index, 1)
        }
      },
      effect(fn) { agentDisposers.push(fn()) },
    },
  }
  t.after(() => {
    for (const dispose of agentDisposers) dispose?.()
  })
  const { ctx } = setup(t, {
    // 间隔与安静期都设 0：两次回合结束就应开口，测试里不等真实时间
    proactive: { minMinutes: 0, maxMinutes: 0, quietMinutes: 0, timeWindow: '' },
  }, (fake) => {
    fake.agents = { list: () => [agent], roots: () => [agent], get: (id) => (id === agent.id ? agent : undefined) }
  })

  // 不触发 agent/created：模拟插件热重载时已经存在的会话
  const seed = ctx.registered.find((tool) => tool.name === 'persona_seed')
  await seed.execute({ name: '阿鱼', user_call: '老大' })
  const remember = ctx.registered.find((tool) => tool.name === 'persona_remember')
  await remember.execute({ title: '旧事', content: '一起去过的地方', path: 'events/trip', salience: 1 })

  const fire = (name, payload) => {
    for (const handler of agentHandlers.get(name) ?? []) handler(payload)
  }
  fire('agent/inbox/inserted', { message: { source: { kind: 'user' } } })
  fire('agent/turn-stopping') // 只校准节奏
  fire('agent/turn-stopping') // 到点开口

  assert.equal(followups.length, 1, '已有会话在热重载后也应能主动开口')
  assert.equal(followups[0].source.kind, 'plugin:personality')
  assert.match(followups[0].content[0].text, /旧事/)
})
