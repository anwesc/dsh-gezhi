import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EDITABLE } from '../src/settings.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * client/client.js 是给宿主模块加载器用的 CJS 工厂（`window.__ModuleLoader__.load`），
 * 不能 import 本地模块。这里用最小的 window + React 桩把它跑起来，
 * 只测工厂导出、slot 注册和纯函数（布局 / 投影 / 飞行角度 / 搜索匹配）。
 */
function loadClient({ react, fetchImpl } = {}) {
  const source = readFileSync(join(ROOT, 'client', 'client.js'), 'utf8')
  let captured = null
  const window = {
    __ModuleLoader__: {
      load(definition) {
        captured = definition
      },
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    devicePixelRatio: 1,
  }
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const stub = react ?? {
    createElement,
    Fragment: 'Fragment',
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: (fn) => fn,
  }
  const require = (name) => {
    if (name === 'react') return stub
    throw new Error(`unexpected require: ${name}`)
  }
  // eslint-disable-next-line no-new-func
  new Function('window', 'require', 'fetch', source)(window, require, fetchImpl)
  assert.ok(captured, 'window.__ModuleLoader__.load 必须被调用')
  return captured.factory(require)
}

test('client: 导出 name/inject，设置挂在左侧「插件」正下方的独立入口', () => {
  const client = loadClient()
  assert.equal(client.name, 'dsh-personality')
  assert.deepEqual(client.inject, ['slots', 'locale'])

  const slots = []
  let dictionaries = null
  const ctx = {
    effect(fn) {
      fn()
      return () => {}
    },
    locale: {
      register(_namespace, value) {
        dictionaries = value
      },
      bind: () => (key) => key,
    },
    slots: {
      inject(name, callback) {
        callback()
      },
      register(meta, component) {
        slots.push({ ...meta, component })
        return () => {}
      },
    },
  }
  client.apply(ctx)

  assert.ok(!slots.some((slot) => slot.name === 'settings.section'), 'DSH 设置页里不能再有入口')
  assert.ok(!slots.some((slot) => slot.name === 'plugins.bundle.config'), '不再占用插件 bundle 详情页')
  assert.ok(!slots.some((slot) => slot.name === 'plugins.row.config'), '不再占用插件行详情页')
  assert.ok(!slots.some((slot) => slot.name === 'plugins.item'), '左侧插件栏自己只列 bundle，不另占条目')

  const page = slots.find((slot) => slot.name === 'main' && slot.key === 'personality')
  assert.ok(page, '必须注册 main 槽的独立设置页面')
  assert.equal(typeof page.component, 'function')
  assert.equal(page.locale, 'dsh-personality')
  const view = page.component()
  assert.equal(view.type, 'section')
  assert.equal(view.props['aria-label'], '人格记忆')
  assert.equal(view.props['data-testid'], 'personality-settings-page')
  assert.equal(view.props.style.height, '100%', '主区页面必须撑满可用高度')

  const row = slots.find((slot) => slot.name === 'sidebar.panellist' && slot.id === 'personality')
  assert.ok(row, '必须注册左侧栏入口')
  assert.equal(row.id, page.key, '侧栏入口 id 必须和 main 面板的 key 相同')
  assert.equal(row.order, 0.5, 'order 0.5 排在 order 0 的「插件」正下方、其他入口之前')
  assert.equal(row.locale, 'dsh-personality')
  assert.equal(row.label(), 'nav')
  assert.equal(typeof row.component, 'function')
  assert.equal(row.component({ size: 16, active: true }).type, 'svg')
  assert.equal(dictionaries.zh.nav, '人格记忆')
  assert.equal(dictionaries.en.nav, 'Personality & memory')

  assert.equal(client.__test.SettingsPage, page.component)
  assert.equal(client.__test.PersonalityNavIcon, row.component)

  const chip = slots.find((slot) => slot.name === 'conversation.input.left')
  assert.ok(chip, '必须注册会话内开关')
  assert.equal(chip.id, 'dsh-personality-session-toggle')
  assert.equal(chip.order, 100)
})

test('client: 五组设置覆盖全部界面字段且不重复，高级默认收起', () => {
  const client = loadClient()
  const { groupOrder, advancedKeys, rowKeys } = client.__test
  assert.deepEqual(groupOrder(), ['basic', 'proactive', 'memory', 'journal', 'advanced'])
  const advanced = client.__test.matchingGroups('').at(-1)
  assert.equal(advanced.open, false)
  assert.deepEqual(advanced.rows.map(row => row.key), advancedKeys())
  assert.ok(advancedKeys().includes('memory.strongThreshold'))
  const keys = rowKeys()
  assert.deepEqual(keys.sort(), Object.keys(EDITABLE).filter(key => key !== 'deviceId').sort())
  assert.ok(!keys.includes('memory.foldMaxPrompts'), '整理提醒上限应该删掉')
  assert.ok(!keys.includes('prompt.order') && !keys.includes('prompt.userOrder'))
})

test('client: 存储仓库在「日记与同步」组里可改，且标为重启生效', () => {
  const { matchingGroups } = loadClient().__test
  const journal = matchingGroups('').find(group => group.id === 'journal')
  const row = journal.rows.find(item => item.key === 'dataDir')
  assert.ok(row, '存储仓库应该出现在日记与同步组')
  assert.equal(row.kind, 'text')
  assert.equal(row.restart, true)
  assert.match(row.hint, /重启/)
})

test('client: 搜索只返回匹配的导航和字段，包括折叠的高级参数', () => {
  const { matchingGroups } = loadClient().__test
  const groups = matchingGroups('常驻阈值')
  assert.deepEqual(groups.map(g => g.id), ['advanced'])
  assert.deepEqual(groups[0].rows.map(row => row.key), ['memory.strongThreshold'])
  assert.deepEqual(matchingGroups('没有这个字段'), [])
})

test('client: 保存期间保留新编辑，底栏优先显示未保存，补丁只含新改动', () => {
  const { mergeSavedDraft, changesOf, saveStatus } = loadClient().__test
  const flat = { 'prompt.maxChars': 800, enabled: true }
  const next = mergeSavedDraft(flat, { ...flat, 'prompt.maxChars': '800' }, { ...flat, 'prompt.maxChars': '900' })
  assert.deepEqual(changesOf(flat, next), { count: 1, patch: { prompt: { maxChars: 900 } } })
  assert.equal(saveStatus(1, new Date()), '1 项未保存')
  assert.match(saveStatus(0, new Date()), /^已保存/)
})

test('client: 重启提示区分待保存和已保存，恢复初始值并保存后清除', () => {
  const { restartNotice } = loadClient().__test
  const initial = { enabled: true }, edited = { enabled: false }
  assert.match(restartNotice(['enabled'], initial, initial, edited), /保存后需重启 DSH：启用人格/)
  assert.match(restartNotice(['enabled'], initial, edited, edited), /已保存，需重启 DSH 生效：启用人格/)
  assert.equal(restartNotice(['enabled'], initial, initial, initial), '')
})

test('client: 宽窄屏均保留数字单位，空输入关联错误提示', () => {
  const { Row, matchingGroups } = loadClient().__test
  const row = matchingGroups('proactive.minminutes')[0].rows[0]
  for (const compact of [true, false]) {
    const view = Row({ row, compact, value: '' })
    const [input, unit] = view.children[1].children
    assert.equal(unit.children[0], '分钟')
    assert.equal(input.props['aria-invalid'], true)
    assert.equal(input.props['aria-describedby'], (compact ? view.children[2] : view.children[0].children[2]).props.id)
  }
})

test('client: 空数字拦截整次保存，显式零可以保存', () => {
  const { changesOf } = loadClient().__test
  const key = 'proactive.minMinutes'
  const base = { [key]: 5, debug: false }
  for (const value of ['', '  ', null, 'abc']) {
    const result = changesOf(base, { [key]: value, debug: true })
    assert.equal(result.patch, null)
    assert.equal(result.count, 2)
    assert.match(result.error, /最短间隔/)
  }
  assert.deepEqual(changesOf(base, { [key]: '0' }).patch, { proactive: { minMinutes: 0 } })
})

test('client: 名片头像与插件的记忆星球图标一致', () => {
  const { PersonaCard } = loadClient().__test
  const avatar = PersonaCard({ status: { phase: 'seed' }, draftName: null }).children[0].children[0]
  assert.equal(avatar.type, 'img')
  assert.match(avatar.props.src, /^data:image\/svg\+xml;charset=utf-8,/)
  const normalize = svg => svg.trim().replace(/>\s+</g, '><')
  const svg = decodeURIComponent(avatar.props.src.split(',')[1])
  assert.equal(normalize(svg), normalize(readFileSync(join(ROOT, 'icon.svg'), 'utf8')))
})

test('client: 名片默认折叠详情，首次命名前不提供改名', () => {
  const { PersonaCard, moodPercent, nameError } = loadClient().__test
  const card = phase => JSON.stringify(PersonaCard({ status: { phase, name: '小鱼', dataDir: 'hidden-dir', mood: { v: 0.69 } }, draftName: null }))
  assert.doesNotMatch(card('seed'), /修改人格名称/)
  assert.match(card('active'), /修改人格名称/)
  assert.match(card('active'), /69%/)
  assert.doesNotMatch(card('active'), /hidden-dir/)
  assert.deepEqual([0, 1, null].map(moodPercent), [0, 100, null])
  for (const value of ['  ', '鱼\n鱼', '🐟'.repeat(33)]) assert.ok(nameError(value))
  assert.equal(nameError('🐟'.repeat(32)), '')
})

test('client: 改名只提交名字，按服务端返回值更新，失败保留草稿', async () => {
  const calls = []
  const { PersonaCard } = loadClient({ fetchImpl: async (url, opts) => {
    calls.push([url, opts.method, JSON.parse(opts.body)])
    return { ok: calls.length > 1, json: async () => calls.length > 1 ? { name: '新名', events: 42 } : { error: '失败' } }
  } }).__test
  const updates = []
  const card = PersonaCard({ status: { phase: 'active', name: '旧名' }, draftName: ' 新名 ',
    setRenaming() {}, setDraftName: v => updates.push(v), onRenamed: result => updates.push(result) })
  const form = card.children.find(node => node?.type === 'form')
  const submit = () => form.props.onSubmit({ preventDefault() {} })
  await submit()
  assert.deepEqual(updates, [])
  await submit()
  assert.deepEqual(calls[1], ['/dsh-personality/rename', 'POST', { name: '新名' }])
  assert.deepEqual(updates, [{ name: '新名', events: 42 }, null])
})

test('client: rowMatches 只匹配标签/键名/说明，忽略大小写', () => {
  const { rowMatches } = loadClient().__test
  const row = { key: 'prompt.maxChars', label: '注入上限', hint: 'Character budget' }

  assert.equal(rowMatches(row, ''), true)
  assert.equal(rowMatches(row, 'maxchars'), true)
  assert.equal(rowMatches(row, '注入'), true)
  assert.equal(rowMatches(row, 'budget'), true)
  assert.equal(rowMatches(row, '不存在'), false)
  assert.equal(rowMatches({ label: '无提示' }, 'prompt'), false)
})

test('client: layoutNodes 按标签聚类、纬度带分布、每个点落在单位球上', () => {
  const { layoutNodes } = loadClient().__test
  const nodes = [
    { id: 'a', tags: ['工作', '约定'], subject: 'self' },
    { id: 'b', tags: ['工作'], subject: 'self' },
    { id: 'c', tags: ['工作'], subject: 'self' },
    { id: 'd', tags: [], subject: 'user' },
  ]
  const points = layoutNodes(nodes)

  assert.equal(points.length, 4)
  assert.deepEqual(points.map((point) => point.node.id).sort(), ['a', 'b', 'c', 'd'])
  for (const point of points) {
    assert.ok(Math.abs(point.x * point.x + point.y * point.y + point.z * point.z - 1) < 1e-9, '必须落在单位球上')
    assert.ok(point.y >= -1 && point.y <= 1)
  }
  // 三个人都归到「工作」，一个人落到 subject:user 带
  assert.deepEqual(
    [...new Set(points.map((point) => point.band))].sort(),
    ['subject:user', '工作'],
  )
  assert.equal(points.filter((point) => point.band === '工作').length, 3)
  // 同一份输入必须给同一份布局（画布每帧重算也不会跳）
  assert.deepEqual(layoutNodes(nodes), points)
  assert.deepEqual(layoutNodes([]), [])
})

test('client: layoutNodes 标签并列时取字典序小的', () => {
  const { layoutNodes } = loadClient().__test
  const points = layoutNodes([
    { id: 'one', tags: ['b', 'a'], subject: 'self' },
    { id: 'two', tags: ['a'], subject: 'self' },
  ])
  assert.deepEqual([...new Set(points.map((point) => point.band))], ['a'])
})

test('client: projectPoint 中心对齐、近大远小、缩放按倍率', () => {
  const { projectPoint } = loadClient().__test
  const width = 520
  const height = 340
  const view = { yaw: 0, pitch: 0, zoom: 1 }

  const center = projectPoint({ node: { id: 'c' }, x: 0, y: 0, z: 0 }, view, width, height)
  assert.equal(center.x, width / 2)
  assert.equal(center.y, height / 2)

  const front = projectPoint({ node: { id: 'f' }, x: 0, y: 0, z: -1 }, view, width, height)
  const back = projectPoint({ node: { id: 'b' }, x: 0, y: 0, z: 1 }, view, width, height)
  assert.ok(front.scale > back.scale, '前面的点看起来更大')
  assert.ok(front.z < back.z, 'z 保留深度用于排序')

  const zoomed = projectPoint({ node: { id: 'z' }, x: 0.5, y: 0, z: 0 }, { ...view, zoom: 2 }, width, height)
  const plain = projectPoint({ node: { id: 'z' }, x: 0.5, y: 0, z: 0 }, view, width, height)
  assert.ok(Math.abs((zoomed.x - width / 2) - (plain.x - width / 2) * 2) < 1e-6)
})

test('client: flyAngles 把节点转到正对镜头', () => {
  const { flyAngles } = loadClient().__test
  const near = (a, b) => Math.abs(a - b) < 1e-9

  assert.ok(near(flyAngles({ x: 0, y: 0, z: 1 }).yaw, 0))
  assert.ok(near(flyAngles({ x: 1, y: 0, z: 0 }).yaw, Math.PI / 2))
  assert.ok(near(flyAngles({ x: 0, y: -1, z: 0 }).pitch, Math.PI / 2))
  assert.ok(near(flyAngles({ x: 0, y: 1, z: 0 }).pitch, -Math.PI / 2))
})

test('client: 自定义补充是全宽多行输入，可恢复默认', () => {
  const { Row, matchingGroups } = loadClient().__test
  const group = matchingGroups('prompt.custom')[0]
  const row = group.rows.find((item) => item.key === 'prompt.custom')
  assert.equal(row.kind, 'textarea')
  assert.equal(row.maxLength, 800)
  assert.equal(row.rows, 4)

  const changed = []
  const view = Row({ row, value: '先给结论', onChange: (value) => changed.push(value), defaultValue: '' })
  assert.equal(view.type, 'div')
  const [control, unit, reset] = view.children[1].children
  assert.equal(control.type, 'textarea')
  assert.equal(control.props.value, '先给结论')
  assert.equal(control.props.maxLength, 800)
  assert.equal(control.props.rows, 4)
  assert.ok(control.props.placeholder.length > 0)
  assert.equal(unit, null)
  assert.equal(reset.type, 'button')
  assert.deepEqual(reset.children, ['恢复默认'])
  reset.props.onClick()
  assert.deepEqual(changed, [''])

  const same = Row({ row, value: '先给结论', onChange() {}, defaultValue: '先给结论' })
  assert.equal(same.children[1].children[2], null)
  const empty = Row({ row, value: '', onChange() {}, defaultValue: '' })
  assert.equal(empty.children[1].children[2], null)
})

test('client: 提示词预览默认折叠，展开后显示人格块与用户模型块', () => {
  const collapsed = loadClient().__test.PromptPreviewCard({ preview: { persona: '人格内容', user: '用户内容' } })
  assert.equal(collapsed.type, 'section')
  assert.equal(collapsed.children[0].props['aria-expanded'], false)
  assert.equal(collapsed.children[1], null)
  assert.match(JSON.stringify(collapsed), /当前提示词预览/)
  assert.match(JSON.stringify(collapsed), /保存后刷新/)

  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const react = {
    createElement,
    Fragment: 'Fragment',
    useState: () => [true, () => {}],
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: (fn) => fn,
  }
  const expanded = loadClient({ react }).__test.PromptPreviewCard({ preview: { persona: '人格内容', user: '' } })
  assert.equal(expanded.children[0].props['aria-expanded'], true)
  const body = expanded.children[1]
  const blocks = body.children[0].children
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].children[0].children[0], '人格块（每轮注入）')
  assert.equal(blocks[0].children[1].children[0], '人格内容')
  assert.equal(blocks[1].children[0].children[0], '用户模型块（关于老大）')
  assert.equal(blocks[1].children[1].children[0], '（当前不会注入）')
})
