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
function loadClient({ react, fetchImpl, storage } = {}) {
  const source = readFileSync(join(ROOT, 'client', 'client.js'), 'utf8')
  let captured = null
  const window = {
    __ModuleLoader__: {
      load(definition) {
        captured = definition
      },
    },
    localStorage: storage ?? { getItem: () => null, setItem() {}, removeItem() {} },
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
  assert.equal(client.name, 'dsh-gezhi')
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
  assert.equal(page.locale, 'dsh-gezhi')
  const view = page.component()
  assert.equal(view.type, 'section')
  assert.equal(view.props['aria-label'], '格·记忆')
  assert.equal(view.props['data-testid'], 'personality-settings-page')
  assert.equal(view.props.style.height, '100%', '主区页面必须撑满可用高度')

  const row = slots.find((slot) => slot.name === 'sidebar.panellist' && slot.id === 'personality')
  assert.ok(row, '必须注册左侧栏入口')
  assert.equal(row.id, page.key, '侧栏入口 id 必须和 main 面板的 key 相同')
  assert.equal(row.order, 0.5, 'order 0.5 排在 order 0 的「插件」正下方、其他入口之前')
  assert.equal(row.locale, 'dsh-gezhi')
  assert.equal(row.label(), 'nav')
  assert.equal(typeof row.component, 'function')
  assert.equal(row.component({ size: 16, active: true }).type, 'svg')
  assert.equal(dictionaries.zh.nav, '格·记忆')
  assert.equal(dictionaries.en.nav, 'Ge · Memory')

  assert.equal(client.__test.SettingsPage, page.component)
  assert.equal(client.__test.PersonalityNavIcon, row.component)

  const chip = slots.find((slot) => slot.name === 'conversation.input.left')
  assert.ok(chip, '必须注册会话内开关')
  assert.equal(chip.id, 'dsh-gezhi-session-toggle')
  assert.equal(chip.order, 100)
})

test('client: 设置分组覆盖全部界面字段且不重复，概览只读，高级默认收起', () => {
  const client = loadClient()
  const { groupOrder, advancedKeys, rowKeys } = client.__test
  assert.deepEqual(groupOrder(), ['overview', 'basic', 'userModel', 'memory', 'models', 'proactive', 'journal'])
  assert.deepEqual(client.__test.matchingGroups('').map(g => g.title), ['概览', '关于格', '关于你', '记忆', '模型与用量', '主动开口', '数据与同步'])
  const groups = client.__test.matchingGroups('')
  const byId = Object.fromEntries(groups.map(group => [group.id, group]))
  assert.deepEqual(byId.overview.rows, [], '概览页只放展示卡片，不放配置项')
  assert.ok(byId.basic.rows.some(row => row.key === 'prompt.custom'))
  assert.ok(!byId.basic.rows.some(row => row.key === 'prompt.userMaxChars'))
  assert.ok(!byId.basic.rows.some(row => row.key === 'userName'), '默认称呼已挪到顶部名片，不再占页签设置项')
  assert.ok(byId.basic.rows.some(row => row.key === 'growthReview.enabled'))
  assert.ok(byId.models.rows.some(row => row.key === 'prompt.userMaxChars'))
  assert.ok(byId.userModel.rows.some(row => row.key === 'userReview.everyTurns'))
  assert.ok(byId.memory.rows.some(row => row.key === 'memory.nudgeEnabled'))
  assert.ok(byId.memory.rows.some(row => row.key === 'memory.gateEnabled'))
  assert.ok(byId.models.rows.some(row => row.key === 'memory.indexMaxChars'))
  assert.ok(byId.models.rows.some(row => row.key === 'memory.globalMaxChars'))
  assert.ok(byId.memory.rows.some(row => row.key === 'distill.enabled'), '自动巩固属于记忆页签')
  assert.ok(byId.memory.rows.some(row => row.key === 'basis.enabled'), '依据核对属于记忆页签')
  assert.ok(!byId.journal.rows.some(row => row.key.startsWith('distill.') || row.key.startsWith('basis.')),
    '自动巩固和依据核对不该留在日记与同步下')
  assert.deepEqual(byId.proactive.rows.map(row => row.key).filter(key => !key.startsWith('proactive.')), [])
  const all = Object.values(byId).flatMap(g => g.rows.map(row => row.key))
  assert.equal(new Set(all).size, all.length)
  assert.ok(advancedKeys().includes('memory.strongThreshold'))
  assert.ok(byId.models.rows.some(row => row.key === 'prompt.maxChars' && !row.advanced))
  assert.ok(!advancedKeys().includes('memory.indexMaxChars'), '索引字数预算是主设置，不该只在高级设置里')
  assert.ok(!advancedKeys().includes('memory.globalMaxChars'))
  assert.ok(!advancedKeys().includes('distill.enabled'), '自动巩固的主开关放回记忆页签')
  assert.ok(!advancedKeys().includes('basis.enabled'), '依据核对的主开关放回记忆页签')
  assert.ok(byId.memory.rows.some(row => row.advanced && row.key === 'memory.strongThreshold'))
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
  assert.equal(row.local, true)
  assert.match(row.hint, /重启/)
  assert.match(row.hint, /本机专用/)
  const remote = journal.rows.find(item => item.key === 'journal.remote')
  assert.equal(remote.local, true, '远程仓库可能含凭据，需要显式标成本机专用')
  const localKeys = matchingGroups('').flatMap(group => group.rows).filter(item => item.local).map(item => item.key)
  assert.deepEqual(localKeys.sort(), ['dataDir', 'journal.remote'])
})

test('client: 搜索只返回匹配的导航和字段，包括折叠的高级参数', () => {
  const { matchingGroups } = loadClient().__test
  const groups = matchingGroups('常驻阈值')
  assert.deepEqual(groups.map(g => g.id), ['memory'])
  assert.deepEqual(groups[0].rows.map(row => row.key), ['memory.strongThreshold'])
  assert.deepEqual(matchingGroups('没有这个字段'), [])
  assert.ok(matchingGroups('推理强度').some(g => g.id === 'models' && g.showModelCard))
})

test('client: 高级栏显示摘要和分区改动数，独立记住展开状态，搜索直接展示字段', () => {
  const saved = new Map()
  const { AdvancedBar, Card, Row, matchingGroups } = loadClient({ storage: {
    getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v),
  } }).__test
  const render = filter => Card({ filter, alwaysOpen: true, draft: {},
    group: matchingGroups(filter).find(g => g.id === 'memory'),
    changedCount: g => g.rows.filter(r => r.key === 'memory.strongThreshold').length,
  })
  const bars = []
  walkTree(render(''), n => { if (n.type === AdvancedBar) bars.push(n) })
  const bar = bars.find(n => n.props.changed === 1)
  const draw = props => AdvancedBar({ ...bar.props, children: bar.children[0], ...props })
  const button = draw().children[0]
  assert.equal(button.props['aria-expanded'], false)
  assert.match(JSON.stringify(button), /1 项未保存/)
  assert.equal(button.props.title, bar.props.rows.map(r => r.label).join('、'))
  assert.match(button.props.title, /常驻阈值/)
  button.props.onClick()
  assert.equal(draw().children[0].props['aria-expanded'], true)
  assert.equal(draw().children[1].length, bar.props.rows.length)
  assert.equal(draw({ section: '其他' }).children[0].props['aria-expanded'], false)
  draw().children[0].props.onClick()
  assert.equal(draw().children[1], null)
  const narrow = Card({ group: matchingGroups('').find(g => g.id === 'memory'),
    draft: {}, changedCount: () => 0, wide: false, expandAll: true })
  const forced = []
  walkTree(narrow, n => { if (n.type === AdvancedBar) forced.push(n) })
  assert.equal(forced.length, bars.length)
  for (const n of forced) {
    const expanded = AdvancedBar({ ...n.props, children: n.children[0] })
    assert.equal(expanded.children[0].props.disabled, true)
    assert.equal(expanded.children[1].length, n.props.rows.length)
  }
  assert.equal(draw().children[1], null, '全局展开不覆盖原来的分组状态')
  const hits = []
  walkTree(render('常驻阈值'), n => {
    assert.notEqual(n.type, AdvancedBar)
    if (n.type === Row) hits.push(n.props.row.key)
  })
  assert.deepEqual(hits, ['memory.strongThreshold'])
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
  assert.match(restartNotice(['enabled'], initial, initial, edited), /保存后需重启 DSH：启用格·记忆/)
  assert.match(restartNotice(['enabled'], initial, edited, edited), /已保存，需重启 DSH 生效：启用格·记忆/)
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

test('client: 主动开口启用时段可配，保存前拦截格式错误', () => {
  const { changesOf, matchingGroups, Row } = loadClient().__test
  const row = matchingGroups('').find(group => group.id === 'proactive').rows.find(item => item.key === 'proactive.timeWindow')
  assert.ok(row, '启用时段应该在主动开口页签')
  assert.equal(row.kind, 'text')
  const key = 'proactive.timeWindow'
  const base = { [key]: '' }
  for (const bad of ['09:00', '24:00-01:00', 'abc', '09:00-10:00, bad']) {
    const result = changesOf(base, { [key]: bad, debug: true })
    assert.equal(result.patch, null, bad)
    assert.equal(result.count, 2)
    assert.match(result.error, /启用时段/)
  }
  assert.deepEqual(
    changesOf(base, { [key]: '9:00~12:00, 14:00-18:00' }).patch,
    { proactive: { timeWindow: '9:00~12:00, 14:00-18:00' } },
  )
  const view = Row({ row, value: 'bad', onChange() {} })
  const input = view.children[1].children[0]
  assert.equal(input.props['aria-invalid'], true)
  assert.equal(input.props['aria-describedby'], 'personality-proactive-timeWindow-error')
  assert.equal(view.children[2].props.id, 'personality-proactive-timeWindow-error')
  assert.equal(Row({ row, value: '09:00-23:00', onChange() {} }).children[1].children[0].props['aria-invalid'], false)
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
  assert.doesNotMatch(card('seed'), /修改格的名字/)
  assert.match(card('active'), /修改格的名字/)
  assert.match(card('active'), /69%/)
  assert.doesNotMatch(card('active'), /hidden-dir/)
  assert.deepEqual([0, 1, null].map(moodPercent), [0, 100, null])
  for (const value of ['  ', '鱼\n鱼', '🐟'.repeat(33)]) assert.ok(nameError(value))
  assert.equal(nameError('🐟'.repeat(32)), '')
})

test('client: 性格卡在「格与心情」页签单独成卡，六轴用整行进度条', () => {
  const { TraitsCard, GroupCards, cardsGoFirst } = loadClient().__test
  const traits = {
    warmth: { v: 0.6, n: 2, pinned: false },
    initiative: { v: 0.5, n: 0, pinned: false },
    rigor: { v: 0.52, n: 1, pinned: true },
    liveliness: { v: 0.5, n: 0, pinned: false },
    directness: { v: 0.5, n: 0, pinned: false },
    attachment: { v: 0.5, n: 0, pinned: false },
  }
  const card = TraitsCard({ status: { phase: 'active', name: '小鱼', traits }, wide: true })
  const json = JSON.stringify(card)
  for (const label of ['性格', '温度', '主动', '严谨', '活泼', '直接', '依恋']) assert.match(json, new RegExp(label))
  assert.match(json, /52%/)
  assert.doesNotMatch(json, /· 锁/, '轴名后不再加「· 锁」，锁只体现在图标的开闭上')
  assert.match(json, /已成长 3 次/)
  assert.match(json, /已成长 3 次 · 已锁 1 根/, '卡片头显示已锁根数')
  assert.match(json, /严谨：已固定/)
  assert.match(json, /温度：观察 2 次/)
  assert.match(json, /六轴慢变量/)
  assert.match(json, /固定温度/, '未固定的轴有「固定」按钮')
  assert.match(json, /解固严谨/, '已固定的轴有「解固」按钮')
  assert.match(json, /"gridTemplateColumns":"3em minmax\(0, 1fr\) 4ch 92px"/, '右列固定宽度，锁住不挤动进度条')
  const chips = []
  let lockedRow = null
  walkTree(card, (node) => {
    if (node.type === 'span' && node.children?.[0] === '已锁定') chips.push(node)
    if (typeof node.props?.title === 'string' && node.props.title.startsWith('严谨：')) lockedRow = node
  })
  assert.equal(chips.length, 1, '只有锁住的轴有「已锁定」胶囊')
  assert.ok(lockedRow, '找到锁住的那一行')
  assert.match(lockedRow.props.style.background, /color-mix/)
  assert.match(lockedRow.props.style.borderLeft, /^2px solid var\(/)

  const narrow = JSON.stringify(TraitsCard({ status: { phase: 'active', name: '小鱼', traits }, wide: false }))
  assert.match(narrow, /性格/)
  assert.doesNotMatch(narrow, /52%/, '窄屏默认折叠，别挡住下面的设置')

  assert.equal(TraitsCard({ status: { phase: 'seed', traits }, wide: true }), null, '等待出生时不展示性格')
  assert.equal(TraitsCard({ status: { phase: 'active' }, wide: true }), null, '旧快照没有 traits 时不渲染')

  const basic = GroupCards({ groupId: 'basic', snapshot: { status: { phase: 'active', traits } }, wide: true })
  assert.equal(basic.type, TraitsCard, '性格卡挂到格与心情页签')
  assert.equal(basic.props.wide, true)
  assert.equal(cardsGoFirst('basic'), true, '性格卡在格与心情页签的设置项上方')
})

test('client: 性格卡的固定/解固按钮走 traits 接口并刷新状态', async () => {
  const traits = {
    warmth: { v: 0.5, n: 0, pinned: false },
    initiative: { v: 0.5, n: 0, pinned: false },
    rigor: { v: 0.55, n: 3, pinned: true },
    liveliness: { v: 0.5, n: 0, pinned: false },
    directness: { v: 0.5, n: 0, pinned: false },
    attachment: { v: 0.5, n: 0, pinned: false },
  }
  const calls = []
  let changed = 0
  const client = loadClient({
    react: reactWithStates([true, '', '']),
    fetchImpl: async (url, opts) => {
      calls.push([url, opts])
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    },
  })
  const tree = client.__test.TraitsCard({
    status: { phase: 'active', traits },
    wide: true,
    onChanged: () => { changed += 1 },
  })
  const buttons = []
  walkTree(tree, (node) => {
    if (node.type === 'button' && typeof node.props?.['aria-label'] === 'string') buttons.push(node)
  })
  assert.equal(buttons.length, 6, '每根轴一个开关按钮')
  const pin = buttons.find((button) => button.props['aria-label'] === '固定温度')
  assert.ok(pin)
  assert.equal(pin.props['aria-pressed'], false)
  assert.equal(pin.children.length, 1)
  assert.equal(pin.children[0].type, 'svg', '按钮只显示锁图标，不显示文字')
  assert.ok(!JSON.stringify(pin.children).includes('固定'), '图标节点里不带可见文字')
  pin.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/dsh-personality/traits')
  assert.equal(calls[0][1].method, 'POST')
  assert.deepEqual(JSON.parse(calls[0][1].body), { action: 'pin', axis: 'warmth', pinned: true })
  assert.equal(changed, 1, '固定成功后刷新设置状态')

  const unpin = buttons.find((button) => button.props['aria-label'] === '解固严谨')
  assert.ok(unpin)
  assert.equal(unpin.props['aria-pressed'], true)
  assert.equal(unpin.children[0].type, 'svg')
  unpin.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(JSON.parse(calls[1][1].body), { action: 'pin', axis: 'rigor', pinned: false })
})

test('client: 称呼控件低调嵌在顶部名片里，设置页文案不再写死「老大」', () => {
  const client = loadClient()
  let input = null
  const changes = []
  const card = client.__test.PersonaCard({
    status: { phase: 'active', name: '小鱼' }, draftName: null, userName: '阿明',
    setUserName: (value) => changes.push(value),
  })
  walkTree(card, (node) => { if (node.props?.id === 'personality-userName') input = node })
  assert.ok(input, '名片里应该有对用户的称呼输入框')
  assert.equal(input.props.value, '阿明')
  assert.equal(input.props.placeholder, '用户')
  input.props.onChange({ target: { value: '小周' } })
  assert.deepEqual(changes, ['小周'])
  assert.match(JSON.stringify(card), /对用户的称呼/)
  assert.match(JSON.stringify(card), /称呼你/, '名片里用更自然的「称呼你」作标签')
  assert.doesNotMatch(JSON.stringify(card), /seed|兜底/, '不再把内部说法摊在用户面前')
  assert.deepEqual(client.__test.changesOf({ userName: '老大' }, { userName: '小周' }),
    { count: 1, patch: { userName: '小周' } }, '挪出页签后仍能检出未保存的称呼改动')

  const source = readFileSync(join(ROOT, 'client', 'client.js'), 'utf8')
  assert.doesNotMatch(source, /老大/, '设置页里给用户看的文案应该统一用「用户」')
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
  assert.equal(row.maxLength, 500)
  assert.equal(row.rows, 4)

  const changed = []
  const view = Row({ row, value: '先给结论', onChange: (value) => changed.push(value), defaultValue: '' })
  assert.equal(view.type, 'div')
  const [control, unit, reset] = view.children[1].children
  assert.equal(control.type, 'textarea')
  assert.equal(control.props.value, '先给结论')
  assert.equal(control.props.maxLength, 500)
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

test('client: 自定义补充的入门模板可一键填入，文本随 prompt.custom 保存', () => {
  const { Row, matchingGroups, CUSTOM_TEMPLATES } = loadClient().__test
  const row = matchingGroups('prompt.custom')[0].rows.find((item) => item.key === 'prompt.custom')
  assert.ok(CUSTOM_TEMPLATES.length >= 3)
  assert.deepEqual(row.templates, CUSTOM_TEMPLATES)

  const changed = []
  const view = Row({ row, value: '', onChange: (value) => changed.push(value) })
  const strip = view.children[2]
  assert.equal(strip.type, 'div')
  assert.equal(strip.children[0].type, 'span')
  const buttons = strip.children.slice(1)
  assert.equal(buttons.length, CUSTOM_TEMPLATES.length)
  assert.equal(buttons[1].children[0], CUSTOM_TEMPLATES[1].label)
  buttons[1].props.onClick()
  assert.deepEqual(changed, [CUSTOM_TEMPLATES[1].text])
})

test('client: 界面配色从页签行移到页头色板，仍写入 ui.theme 并映射颜色变量', () => {
  const client = loadClient()
  const { ThemePicker, THEMES, themeVars, matchingGroups, changesOf, rowKeys, advancedKeys } = client.__test
  assert.ok(!matchingGroups('').flatMap((group) => group.rows).some((row) => row.key === 'ui.theme'),
    '界面配色不再作为基本页签里的设置行')
  assert.ok(rowKeys().includes('ui.theme'), '保存补丁仍要认识 ui.theme')
  assert.ok(!advancedKeys().includes('ui.theme'))
  assert.deepEqual(changesOf({ 'ui.theme': 'default' }, { 'ui.theme': 'violet' }).patch, { ui: { theme: 'violet' } })

  const closed = ThemePicker({ value: 'violet', onChange: () => {} })
  const trigger = closed.children[0]
  assert.equal(trigger.type, 'button')
  assert.equal(trigger.props['aria-haspopup'], 'menu')
  assert.equal(trigger.props['aria-expanded'], false)
  assert.match(trigger.props['aria-label'], /界面配色：暮山紫/)
  assert.equal(closed.children[1], null, '点开之前不占版面')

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
  const openClient = loadClient({ react }).__test
  const changed = []
  const opened = openClient.ThemePicker({ value: 'default', onChange: (value) => changed.push(value) })
  assert.equal(opened.children[0].props['aria-expanded'], true)
  const menu = opened.children[1]
  assert.equal(menu.props.role, 'menu')
  assert.equal(menu.children.length, THEMES.length)
  assert.deepEqual(menu.children.map((item) => item.props['aria-checked']), [true, false, false, false, false])
  assert.equal(menu.children[2].children[1].children[0], '暮山紫')
  menu.children[2].props.onClick()
  assert.deepEqual(changed, ['violet'])

  assert.deepEqual(themeVars('default'), {})
  assert.deepEqual(themeVars('missing'), {})
  assert.equal(themeVars('violet')['--dsw-alias-brand-primary-new-colorprimary-new-color'], '#7460d8')
  assert.equal(themeVars('violet')['--dsw-alias-state-done-primary'], '#b05ccf')
  assert.equal(themeVars('ocean')['--dsw-static-deepseek-600'], '#2f7dbd')
  const source = readFileSync(join(ROOT, 'client', 'client.js'), 'utf8')
  assert.match(source, /\.\.\.themeVars\(draft\['ui\.theme'\]\)/)
  assert.match(source, /ThemePicker, \{ value: draft\['ui\.theme'\]/)
  assert.match(source, /<header>|h\('header', \{ style: S\.pageHeading \}/)
})

test('client: 心情三条色和性格六轴色都由主题模板独立配色，互不相同', () => {
  const { MOOD_COLORS, TRAIT_COLORS, THEMES, themeVars } = loadClient().__test
  for (const axis of ['v', 'e', 't']) assert.match(MOOD_COLORS[axis], new RegExp(`--dsh-geizhi-mood-${axis}`))
  for (const color of Object.values(TRAIT_COLORS)) assert.match(color, /--dsh-geizhi-trait-\d/)

  const named = THEMES.filter((theme) => theme.accent)
  assert.ok(named.length >= 4)
  for (const theme of named) {
    assert.equal(theme.mood.length, 3, `${theme.id}：三个心情色`)
    assert.equal(new Set(theme.mood).size, 3, `${theme.id}：三个心情色要互不相同`)
    assert.equal(theme.traits.length, 6, `${theme.id}：六个性格轴色`)
    assert.equal(new Set(theme.traits).size, 6, `${theme.id}：六个性格轴色要互不相同`)
    const vars = themeVars(theme.id)
    assert.equal(vars['--dsh-geizhi-mood-v'], theme.mood[0])
    assert.equal(vars['--dsh-geizhi-mood-e'], theme.mood[1])
    assert.equal(vars['--dsh-geizhi-mood-t'], theme.mood[2])
    assert.equal(vars['--dsh-geizhi-trait-5'], theme.traits[5])
  }
  // 默认主题不注入覆盖变量，走宿主语义色的回退
  assert.equal(themeVars('default')['--dsh-geizhi-mood-v'], undefined)
  assert.match(MOOD_COLORS.v, /--dsw-alias-state-warn-primary/)
  assert.match(MOOD_COLORS.e, /--dsw-alias-state-success-primary/)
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
  assert.equal(blocks[0].children[0].children[0].children[0], '格·记忆块（每轮注入）')
  assert.equal(blocks[0].children[1].children[0], '人格内容')
  assert.equal(blocks[1].children[0].children[0].children[0], '用户模型块（关于用户）')
  assert.equal(blocks[1].children[1].children[0], '（当前不会注入）')
})

test('client: 提示词预览展开后按人格块组成逐块显示字数与裁剪状态', () => {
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
  const preview = {
    persona: '人格内容\n【用户补充】\n补充',
    user: '用户内容',
    budget: {
      persona: {
        maxChars: 400,
        used: 8,
        originalChars: 200,
        hardTruncated: false,
        parts: [
          { key: 'core', label: '底线与格', chars: 8, kept: true, text: '底线原文', keptText: '底线内容', keptChars: 8 },
          { key: 'memory', label: '记忆索引', chars: 12, kept: false, text: '记忆原文', keptText: '', keptChars: 0 },
        ],
        custom: { maxChars: 500, used: 2, originalChars: 2, truncated: false, text: '补充' },
      },
      user: { maxChars: 400, used: 4, originalChars: 4, truncated: false },
    },
  }
  const expanded = loadClient({ react }).__test.PromptPreviewCard({ preview })
  const body = expanded.children[1]
  assert.equal(body.children.length, 2, '有预算时正文分预算面板和逐块文本')
  const panel = body.children[0]
  const json = JSON.stringify(panel)
  assert.match(json, /注入预算/)
  assert.match(json, /格·记忆块 8 \/ 400 字/)
  assert.match(json, /用户模型 4 \/ 400 字/)
  assert.match(json, /用户补充 2 \/ 500 字/)
  assert.match(json, /超过上限：这份预览会整块裁掉 记忆索引 12 字。/)
  assert.match(json, /先整块丢：提醒 → 旧情节 → 记忆索引/)
  assert.match(json, /不含每轮动态加入的历史召回、旧情节和提醒/)
  assert.doesNotMatch(json, /这份预览的组成/)

  const blocks = body.children[1].children
  assert.equal(blocks.length, 4, '人格块拆成 core / memory 两块，另加用户补充和用户模型块')
  const [coreBlock, memoryBlock, customBlock, userBlock] = blocks
  assert.equal(coreBlock.children[0].children[0].children[0], '底线与格')
  assert.equal(coreBlock.children[0].children[1].children[0], '8 字')
  assert.equal(coreBlock.children[1].children[0], '底线内容')
  assert.equal(memoryBlock.children[0].children[0].children[0], '记忆索引')
  assert.equal(memoryBlock.children[0].children[1].children[0], '12 字 · 已裁')
  assert.equal(memoryBlock.children[1].children[0], '记忆原文')
  assert.equal(memoryBlock.children[1].props.style.opacity, 0.55)
  assert.equal(customBlock.children[0].children[0].children[0], '用户补充')
  assert.equal(customBlock.children[0].children[1].children[0], '2 / 500 字')
  assert.equal(customBlock.children[1].children[0], '补充')
  assert.equal(userBlock.children[0].children[1].children[0], '4 / 400 字')

  const hard = loadClient({ react }).__test.PromptPreviewCard({
    preview: {
      ...preview,
      budget: {
        ...preview.budget,
        persona: {
          ...preview.budget.persona,
          hardTruncated: true,
          used: 8,
          parts: [{
            key: 'core', label: '底线与格', chars: 8, kept: true,
            text: '原始底线原文', keptText: '底线原文…', keptChars: 5,
          }],
        },
      },
    },
  })
  const hardJson = JSON.stringify(hard)
  assert.match(hardJson, /已把「底线与格」硬截到 8 字/)
  assert.match(hardJson, /末尾加「…」/)
  assert.match(hardJson, /保留 5 \/ 8 字 · 已硬截/)
  assert.match(hardJson, /底线原文…/)

  const offAndTruncated = loadClient({ react }).__test.PromptPreviewCard({
    preview: {
      ...preview,
      budget: {
        ...preview.budget,
        user: { maxChars: 0, used: 0, originalChars: 0, truncated: false },
        persona: {
          ...preview.budget.persona,
          parts: [{ key: 'core', label: '底线与格', chars: 8, kept: true }],
          custom: { maxChars: 500, used: 500, originalChars: 520, truncated: true },
        },
      },
    },
  })
  const offJson = JSON.stringify(offAndTruncated)
  assert.match(offJson, /用户模型 已关/)
  assert.match(offJson, /用户补充 500 \/ 500 字 · 已截断/)
  assert.match(offJson, /未触发裁剪，余量 392 字/)
})

test('client: 信息卡各归其位：概览只读，用户模型卡与记忆健康卡回到各自页签', () => {
  const { GroupCards, BackgroundModelCard, UsageCard, PromptPreviewCard, UserModelCard, GraphCard, HealthCard, TraitsCard, groupOrder, cardsGoFirst } = loadClient().__test

  const overview = GroupCards({ groupId: 'overview', snapshot: { preview: { persona: '人格内容' } }, wide: true })
  assert.equal(overview.type, 'Fragment')
  assert.deepEqual(overview.children.map((item) => item.type), [UsageCard, PromptPreviewCard, GraphCard])
  assert.equal(overview.children[0].props.compact, true)
  assert.deepEqual(GroupCards({ groupId: 'models' }).children.map(item => item.type), [BackgroundModelCard, UsageCard])
  assert.equal(overview.children[1].props.defaultOpen, true, '宽屏概览默认展开提示词预览')
  const narrowOverview = GroupCards({ groupId: 'overview', snapshot: { preview: { persona: '人格内容' } }, wide: false })
  assert.equal(narrowOverview.children[1].props.defaultOpen, false, '窄屏预览保持折叠，别挡住下面的设置')

  const userModel = GroupCards({ groupId: 'userModel', snapshot: {} })
  assert.equal(userModel.type, UserModelCard, '用户模型卡回到用户模型页签')
  assert.equal(cardsGoFirst('userModel'), true, '用户模型卡在用户模型页签的设置项上方')

  const memory = GroupCards({ groupId: 'memory', snapshot: { status: { health: null } } })
  assert.equal(memory.type, HealthCard, '记忆健康卡回到记忆页签；图谱留在概览')
  assert.equal(memory.props.health, null)
  assert.equal(cardsGoFirst('memory'), true, '记忆健康卡在记忆页签的设置项上方')

  const basic = GroupCards({ groupId: 'basic', snapshot: { status: { phase: 'active', traits: {} } }, wide: true })
  assert.equal(basic.type, TraitsCard, '性格卡在格与心情页签')
  assert.equal(cardsGoFirst('basic'), true, '性格卡在格与心情页签的设置项上方')

  for (const id of groupOrder()) {
    if (id === 'overview' || id === 'basic' || id === 'userModel' || id === 'memory' || id === 'models') continue
    assert.equal(GroupCards({ groupId: id, snapshot: {} }), null, `${id} 分组不该挂信息卡`)
  }
})

/**
 * 给需要「展开后」视图的卡片用：按 useState 调用顺序喂状态，setter 是空函数。
 * 只改写 state 的组件用这个就够，副作用（useEffect）仍不跑。
 */
function reactWithStates(states) {
  let index = 0
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  return {
    createElement,
    Fragment: 'Fragment',
    useState: (initial) => {
      const value = states[index]
      index += 1
      return [value === undefined ? (typeof initial === 'function' ? initial() : initial) : value, () => {}]
    },
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: (fn) => fn,
  }
}

function walkTree(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) walkTree(item, visit)
    return
  }
  if (!node || typeof node !== 'object') return
  visit(node)
  for (const child of node.children ?? []) walkTree(child, visit)
}

test('client: 调用预算的总限和分项归模型页，支持零额度和搜索', () => {
  const { matchingGroups, changesOf } = loadClient().__test
  const rows = matchingGroups('').find(g => g.id === 'models').rows.filter(r => r.section === '后台调用预算')
  assert.deepEqual(rows.map(r => r.key), ['background.enabled', 'background.maxPerDay', 'userReview.maxPerDay', 'growthReview.maxPerDay', 'distill.maxPerDay', 'basis.maxPerDay'])
  assert.deepEqual(rows.slice(1).map(r => r.max), [100, 50, 10, 10, 100])
  assert.ok(rows.slice(2).every(r => r.advanced && r.min === 0))
  assert.deepEqual(changesOf({ 'basis.maxPerDay': 2 }, { 'basis.maxPerDay': '0' }).patch, { basis: { maxPerDay: 0 } })
  assert.ok(matchingGroups('token').some(g => g.showUsage))
})

test('client: 今日后台用量区分手动、失败、部分未知、完全未知和无快照，支持刷新', async () => {
  const { UsageCard } = loadClient().__test
  const empty = { auto: 0, manual: 0, limit: 2, failed: 0, input: 0, output: 0, missingInput: 0, missingOutput: 0 }
  const usage = { date: '2027-01-02', limit: 1, enabled: true, tasks: {
    userReview: { ...empty, auto: 1, input: 345, missingOutput: 1 },
    growthReview: { ...empty, manual: 1, failed: 1, missingInput: 1, missingOutput: 1, cooldownUntil: Date.now() + 30000 },
    distill: empty, basis: empty,
  } }
  let calls = 0
  const tree = UsageCard({ usage, onChanged: () => { calls++ } })
  const text = JSON.stringify(tree)
  for (const label of ['345（另 1 次未知）', '输出 Token：未知', '手动 1 次 · 失败 1 次', '自动额度已用完', '自动调用暂停至', '观察整理', '性格成长', '自动巩固', '依据复核']) assert.ok(text.includes(label), label)
  const compact = JSON.stringify(UsageCard({ usage, compact: true }))
  assert.doesNotMatch(compact, /观察整理/)
  assert.match(compact, /345（另 1 次未知）/)
  assert.match(JSON.stringify(UsageCard({ usage: null })), /暂时无法读取/)
  const history = JSON.stringify(UsageCard({ usage: { ...usage, meteredSince: usage.date,
    trend: [{ ...empty, date: '2027-01-01' }, { ...empty, auto: 3, date: usage.date, tracked: 2, effective: 1 }],
    status: { userReview: { pending: 1, oldestAt: '2027-01-02T09:00:00Z' } },
    lastEffectiveAt: { userReview: '2027-01-02T10:00:00Z' },
  } }))
  for (const label of ['首次计量 2027-01-02', '2027-01-01 · 未计量', '50.0%（1/2）', '最早待处理', '上次有效整理']) assert.ok(history.includes(label), label)
  const blank = UsageCard({ compact: true, usage: { ...usage, tasks: {
    userReview: empty, growthReview: empty, distill: empty, basis: empty,
  } }, onChanged: () => {} })
  assert.match(JSON.stringify(blank), /今天尚未记录到后台请求/)
  assert.match(JSON.stringify(blank), /—/)
  assert.equal(blank.children[0].props.style.width, 'auto')
  assert.equal(blank.children[0].children.at(-1).props.style.flex, '0 0 auto')
  await tree.children[0].children.at(-1).props.onClick()
  assert.equal(calls, 1)
})

test('client: 整理状态、预留和七日趋势兼容旧快照并区分未知值', () => {
  const { UsageCard, matchingGroups } = loadClient().__test
  const empty = { auto: 0, manual: 0, failed: 0, input: 0, output: 0, missingInput: 0, missingOutput: 0, limit: 2 }
  const usage = { enabled: true, limit: 4, reserved: true, date: '2027-01-07',
    tasks: { userReview: { ...empty, auto: 2 }, growthReview: { ...empty, auto: 1 }, distill: empty, basis: empty },
    status: { userReview: { pending: 7, reason: '等待空闲', lastAt: '2027-01-07T11:00:00+08:00' }, basis: { pending: 0, reason: '没有变化', lastAt: null } },
    trend: Array.from({ length: 7 }, (_, n) => ({ ...empty, date: `2027-01-0${n+1}`, auto: n, input: n * 10, missingInput: n ? 1 : 0, missingOutput: n })) }
  const text = JSON.stringify(UsageCard({ usage }))
  for (const label of ['待处理 7 条', '等待空闲', '上次整理 —', '最后 1 次自动额度预留', '近七日趋势', '分日明细', '输入 60（另 1 次未知） · 输出 未知', '输入 — · 输出 —']) assert.ok(text.includes(label), label)
  assert.doesNotMatch(JSON.stringify(UsageCard({ usage, compact: true })), /近七日趋势|待处理 7 条/)
  assert.doesNotMatch(JSON.stringify(UsageCard({ usage: { ...usage, status: null, trend: [null, {}] } })), /近七日趋势|Invalid Date/)
  assert.ok(matchingGroups('整理状态').some(g => g.showUsage))
  const rows = matchingGroups('').flatMap(g => g.rows)
  assert.equal(rows.find(r => r.key === 'proactive.maxPerDay').max, 100)
  assert.match(rows.find(r => r.key === 'basis.checkMinutes').hint, /每回合结束/)
})

test('client: 记忆健康展开后显示各范围索引，点「整理」只提交那个工作区', async () => {
  const health = { score: 82, grade: 'B', checks: [], freshness: {}, size: { pages: 3, observations: 2, chars: 999 }, stale: [] }
  const view = {
    scopes: [
      { key: 'global', scope: 'global', workspace: null, label: '全局', pages: 1, candidates: 1, omitted: 0,
        budget: { lines: 6, chars: 600 }, entries: [{ path: 'notes/global', text: '全局要点', via: 'strong' }] },
      { key: 'workspace:ws1', scope: 'workspace', workspace: 'ws1', label: '项目甲', pages: 2, candidates: 0, omitted: 1, legacy: true,
        budget: { lines: 8, chars: 900 }, entries: [] },
    ],
    total: { scopes: 2, pages: 3, lines: 1, candidates: 1, omitted: 1 },
  }
  const calls = []
  let changed = 0
  const client = loadClient({
    react: reactWithStates([true, view, '', false, '', '', '']),
    fetchImpl: async (url, opts) => {
      calls.push([url, opts])
      return { ok: true, status: 200, json: async () => ({ ...view, ok: true, message: '整理好了', scopes: view.scopes }) }
    },
  })
  const tree = client.__test.HealthCard({ health, onChanged: () => { changed += 1 } })
  const text = JSON.stringify(tree)
  assert.match(text, /记忆索引/)
  assert.match(text, /全局 \+ 当前工作区/)
  assert.match(text, /全局要点/)
  assert.match(text, /稳固/)
  assert.match(text, /项目甲/)
  assert.match(text, /旧目录名/)
  assert.match(text, /排队 1/)
  assert.match(text, /共 2 个范围/)
  assert.match(text, /1 条 · 4\/600 字/)

  const organizeButtons = []
  walkTree(tree, (node) => {
    if (node.type === 'button' && node.children?.[0] === '整理') organizeButtons.push(node)
  })
  assert.equal(organizeButtons.length, 2, '每个范围一个整理按钮')
  assert.equal(organizeButtons[1].props.disabled, false)
  organizeButtons[1].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/dsh-personality/memory-index')
  assert.equal(calls[0][1].method, 'POST')
  assert.deepEqual(JSON.parse(calls[0][1].body), { action: 'organize', scope: 'workspace', workspace: 'ws1' })
  assert.equal(changed, 1, '整理成功后刷新体检快照')
})

test('client: 用户模型展开后是统计块 + 带原话的观察卡 + 关联记忆页', () => {
  const model = {
    counts: { observations: 2, confident: 1, pages: 1 },
    observations: [
      { key: '作息', value: '早上写代码', confidence: 0.8, evidence: '我早上写代码', count: 3,
        history: [{ value: '夜里写代码', at: '2026-12-19T10:00:00+08:00' }] },
      { key: '口味', value: '吃得淡', confidence: 0.2, evidence: '', count: 0 },
    ],
    pages: [{ path: 'notes/a', title: '标题A', gist: '要点A' }],
  }
  const client = loadClient({ react: reactWithStates([model, '', '', '', true, '', '']) })
  const tree = client.__test.UserModelCard()
  const text = JSON.stringify(tree)
  // 卡片标题具体说明内容，避免与页签重名。
  const cardTitles = []
  walkTree(tree, (node) => {
    if (node.type === 'span' && node.children?.[0] === '观察与关联记忆') cardTitles.push(node)
  })
  assert.equal(cardTitles.length, 1, '「关于你」页签展示观察与关联记忆')
  assert.match(text, /它眼里的你：观察必须带原话/)
  assert.match(text, /条观察/)
  assert.match(text, /条较确定/)
  assert.match(text, /条记忆页/)
  assert.match(text, /较确定/)
  assert.match(text, /待确认/)
  assert.match(text, /原话：“我早上写代码”/)
  assert.match(text, /没有留下原话/)
  assert.match(text, /更新过 1 次/)
  assert.match(text, /旧值：夜里写代码/)
  assert.match(text, /标题A/)
  assert.match(text, /要点A/)
  // 展开态默认没有搜索框（两条观察，不到 5 条）
  assert.doesNotMatch(text, /"type":"search"/)

  // 单条删除：完整文字 + 红色危险样式（观察两条、关联页一条）。
  const deleteButtons = []
  walkTree(tree, (node) => {
    if (node.type === 'button' && node.children?.[0] === '删除') deleteButtons.push(node)
  })
  assert.equal(deleteButtons.length, 3)
  for (const button of deleteButtons) {
    assert.notEqual(button.props.style.color, 'inherit')
    assert.match(button.props.style.color, /error-primary/)
  }
})

test('client: 整理返回 200 但 ok:false 时仍把提示显示出来', async () => {
  const health = { score: 82, grade: 'B', checks: [], freshness: {}, size: { pages: 0, observations: 0, chars: 0 }, stale: [] }
  const view = {
    scopes: [
      { key: 'global', scope: 'global', workspace: null, label: '全局', pages: 1, candidates: 0, omitted: 0,
        budget: { lines: 6, chars: 600 }, entries: [] },
    ],
    total: { scopes: 1, pages: 1, lines: 0, candidates: 0, omitted: 0 },
  }
  let notice = ''
  let index = 0
  const states = [true, view, '', false, '', '', '', '', [], false, '', true]
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const react = {
    createElement,
    Fragment: 'Fragment',
    useState: () => {
      const at = index
      index += 1
      return [states[at], (value) => { if (at === 5) notice = value }]
    },
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: (fn) => fn,
  }
  const client = loadClient({
    react,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      ...view, ok: false, code: 'empty', error: '没得整理', message: '没得整理',
    }) }),
  })
  const tree = client.__test.HealthCard({ health })
  let button = null
  walkTree(tree, (node) => {
    if (node.type === 'button' && node.children?.[0] === '整理') button = node
  })
  assert.ok(button)
  button.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(notice, '没得整理')
})

function viewWithChoices() {
  return {
    scopes: [
      {
        key: 'global', scope: 'global', workspace: null, label: '全局', pages: 1, candidates: 1, omitted: 0, manual: false,
        budget: { chars: 600 }, usedChars: 4, entries: [{ path: 'notes/global', text: '全局要点', via: 'strong' }],
        choices: [{ path: 'notes/global', title: '全局标题', gist: '全局要点', selected: true }],
      },
      {
        key: 'workspace:ws1', scope: 'workspace', workspace: 'ws1', label: '项目甲', pages: 2, candidates: 2, omitted: 0, manual: true,
        budget: { chars: 900 }, usedChars: 6,
        entries: [{ path: 'notes/a2', text: '工作区要点', via: 'manual', linked: false }],
        choices: [
          { path: 'notes/a1', title: '标题A1', gist: '要点A1', selected: false },
          { path: 'notes/a2', title: '标题A2', gist: '要点A2', selected: true },
        ],
      },
    ],
    total: { scopes: 2, pages: 3, lines: 2, candidates: 3, omitted: 0 },
  }
}

test('client: 记忆索引自选编辑与保存：列出可选页、按勾选顺序提交 set-index、可恢复自动', async () => {
  const health = { score: 82, grade: 'B', checks: [], freshness: {}, size: { pages: 3, observations: 0, chars: 0 }, stale: [] }
  const view = viewWithChoices()
  const calls = []
  const client = loadClient({
    react: reactWithStates([true, view, '', false, '', '', '', 'workspace:ws1', ['notes/a2'], false, '']),
    fetchImpl: async (url, opts) => {
      calls.push([url, opts])
      return { ok: true, status: 200, json: async () => ({ ...view, ok: true, message: '已保存自选索引' }) }
    },
  })
  const tree = client.__test.HealthCard({ health, onChanged: () => {} })
  const text = JSON.stringify(tree)
  assert.match(text, /自选/)
  assert.match(text, /保存自选/)
  assert.match(text, /恢复自动/)
  assert.match(text, /已选 1 \/ 2 页/)
  assert.match(text, /标题A1/)
  assert.match(text, /要点A1/)
  const boxes = []
  const buttons = new Map()
  walkTree(tree, (node) => {
    if (node.type === 'input' && node.props.type === 'checkbox') boxes.push(node)
    if (node.type === 'button') {
      const label = node.children?.[0]
      if (!buttons.has(label)) buttons.set(label, [])
      buttons.get(label).push(node)
    }
  })
  assert.equal(boxes.length, 2, '只编辑这个工作区，可选页只来自该范围的 choices')
  assert.equal(boxes[0].props.checked, false)
  assert.equal(boxes[1].props.checked, true)

  buttons.get('保存自选')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    action: 'set-index', scope: 'workspace', workspace: 'ws1', paths: ['notes/a2'], manual: true,
  })

  buttons.get('恢复自动')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(JSON.parse(calls[1][1].body), {
    action: 'set-index', scope: 'workspace', workspace: 'ws1', paths: [],
  })
})

test('client: 后台模型卡片用主题化菜单列出可选模型和推理强度', () => {
  const data = {
    ok: true, available: true, editable: true,
    current: { model: 'primary', reasoningEffort: null },
    primary: { provider: 'deepseek-official', model: 'deepseek-flash' },
    providers: [
      { id: 'deepseek-official', name: 'DeepSeek', models: [
        { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }] },
      ] },
      { id: 'yowoapic', name: 'Yowo', models: [
        { id: 'gpt-6.3-astra', name: 'gpt-6.3-astra', efforts: [] },
      ] },
    ],
    efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }],
  }
  const client = loadClient({ react: reactWithStates([true, data, 'primary', '', false, '', '']) })
  const tree = client.__test.BackgroundModelCard({ defaultOpen: true })
  const menus = []
  const buttons = []
  walkTree(tree, (node) => {
    if (node.type === client.__test.InlineMenu) menus.push(node)
    if (node.type === 'button') buttons.push(node)
  })
  assert.equal(menus.length, 2)
  const modelOptions = menus[0].props.options.map((item) => item.label)
  assert.ok(modelOptions.includes('跟随会话模型（默认）'))
  assert.ok(modelOptions.includes('跟随共用辅助模型'))
  assert.ok(modelOptions.includes('DeepSeek-V4.1-Flash · deepseek-flash'))
  assert.equal(menus[0].props.searchable, true, '模型很多时要能搜')
  assert.equal(menus[0].props.label, '跟随会话模型（默认）')
  const effortOptions = menus[1].props.options.map((item) => item.label)
  assert.ok(effortOptions.includes('低'))
  assert.ok(effortOptions.includes('高'))
  assert.match(JSON.stringify(tree), /后台模型/)
  const save = buttons.find((button) => button.children?.[0] === '保存模型')
  assert.ok(save)
  assert.equal(save.props.disabled, true, '没改动时保存按钮不可用')
  data.effortByChoice = { primary: data.efforts, auxiliary: [{ id: 'off', name: '关闭' }] }
  const switched = loadClient({ react: reactWithStates([true, data, 'auxiliary', 'high', false, '', '']) })
  const options = []
  walkTree(switched.__test.BackgroundModelCard({ defaultOpen: true }), node => {
    if (node.props?.ariaLabel === '后台模型推理强度') {
      assert.equal(node.props.value, '')
      options.push(...node.props.options.map(item => item.value))
    }
  })
  assert.deepEqual(options, ['', 'off'])
})

test('client: 主题化下拉菜单按提供方分组，选中项打勾，可搜索可滚动', () => {
  const options = [
    { value: 'primary', label: '跟随会话模型（默认）' },
    { value: 'route:0', label: 'DeepSeek-V4.1-Flash · deepseek-flash', group: 'DeepSeek API' },
    { value: 'route:1', label: 'DeepSeek-V4-Pro · deepseek-v4-pro', group: 'DeepSeek API' },
    { value: 'route:2', label: 'claude-opus-5-5', group: 'yowoapic' },
  ]
  const client = loadClient({ react: reactWithStates([true, '', '']) })
  const tree = client.__test.InlineMenu({
    value: 'route:1', options, searchable: true, ariaLabel: '后台模型', onChange: () => {},
  })
  const text = JSON.stringify(tree)
  assert.match(text, /role":"listbox"/)
  assert.match(text, /DeepSeek API/)
  assert.match(text, /yowoapic/)
  assert.match(text, /搜模型或提供方/)
  assert.match(text, /maxHeight":280/)
  assert.ok(text.includes('✓'), '当前选中项要打勾')
  // 收起时不渲染弹层：listbox 不出现，只留触发按钮
  const closed = loadClient({ react: reactWithStates([false, '', '']) }).__test.InlineMenu({
    value: 'route:1', options, searchable: true, ariaLabel: '后台模型', onChange: () => {},
  })
  assert.doesNotMatch(JSON.stringify(closed), /"role":"listbox"/)
  assert.doesNotMatch(JSON.stringify(closed), /"role":"option"/)
  assert.match(JSON.stringify(closed), /DeepSeek-V4-Pro · deepseek-v4-pro/)
})

test('client: 打开自选时先勾上当前索引的页，取消勾选保存即可移出索引', async () => {
  const health = { score: 82, grade: 'B', checks: [], freshness: {}, size: { pages: 3, observations: 0, chars: 0 }, stale: [] }
  const view = viewWithChoices()
  view.scopes[0].pickedPaths = ['notes/global']
  const states = [true, view, '', false, '', '', '', '', [], false, '']
  let index = 0
  const setters = {}
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const react = {
    createElement,
    Fragment: 'Fragment',
    useState: (initial) => {
      const at = index
      index += 1
      const value = states[at] === undefined ? (typeof initial === 'function' ? initial() : initial) : states[at]
      return [value, (next) => { setters[at] = next }]
    },
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: (fn) => fn,
  }
  const client = loadClient({ react })
  const tree = client.__test.HealthCard({ health })
  let edit = null
  walkTree(tree, (node) => {
    if (node.type === 'button' && node.children?.[0] === '自选') edit = edit ?? node
  })
  assert.ok(edit)
  edit.props.onClick()
  assert.equal(setters[7], 'global', '点自选会打开该范围的编辑器')
  assert.deepEqual(setters[8], ['notes/global'], '草稿默认带入当前进索引的页，而不是空选')
})

test('client: 自选全部取消后可点「清空索引」，提交 manual 空数组（不是恢复自动）', async () => {
  const health = { score: 82, grade: 'B', checks: [], freshness: {}, size: { pages: 3, observations: 0, chars: 0 }, stale: [] }
  const view = viewWithChoices()
  const calls = []
  const client = loadClient({
    react: reactWithStates([true, view, '', false, '', '', '', 'global', [], false, '']),
    fetchImpl: async (url, opts) => {
      calls.push([url, opts])
      return { ok: true, status: 200, json: async () => ({ ...view, ok: true, message: '已清空这个范围的索引，记忆还在' }) }
    },
  })
  const tree = client.__test.HealthCard({ health, onChanged: () => {} })
  assert.match(JSON.stringify(tree), /清空索引/)
  let button = null
  walkTree(tree, (node) => {
    if (node.type === 'button' && node.children?.[0] === '清空索引') button = node
  })
  assert.ok(button)
  button.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    action: 'set-index', scope: 'global', paths: [], manual: true,
  })
})

test('client: 只有工作区行有「删除」，二次确认后才提交 forget-scope', async () => {
  const health = { score: 82, grade: 'B', checks: [], freshness: {}, size: { pages: 3, observations: 0, chars: 0 }, stale: [] }
  const view = viewWithChoices()
  const calls = []
  const client = loadClient({
    react: reactWithStates([true, view, '', false, '', '', '', '', [], false, 'workspace:ws1']),
    fetchImpl: async (url, opts) => {
      calls.push([url, opts])
      return { ok: true, status: 200, json: async () => ({ ...view, ok: true, message: '已删除这个工作区的记忆' }) }
    },
  })
  const tree = client.__test.HealthCard({ health, onChanged: () => {} })
  const text = JSON.stringify(tree)
  assert.match(text, /删除「项目甲」的 2 页记忆/)
  let deleteButtons = 0
  let confirmButton = null
  walkTree(tree, (node) => {
    if (node.type === 'button' && node.children?.[0] === '删除') deleteButtons += 1
    if (node.type === 'button' && node.children?.[0] === '确认删除') confirmButton = node
  })
  assert.equal(deleteButtons, 1, '全局行没有整范围删除按钮')
  assert.ok(confirmButton)
  confirmButton.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(JSON.parse(calls[0][1].body), { action: 'forget-scope', scope: 'workspace', workspace: 'ws1' })
})

test('client: 记忆索引可以收起，收起后只留标题与刷新按钮', () => {
  const health = { score: 82, grade: 'B', checks: [], freshness: {}, size: { pages: 3, observations: 0, chars: 0 }, stale: [] }
  const view = viewWithChoices()

  const expanded = loadClient({ react: reactWithStates([true, view]) }).__test.HealthCard({ health })
  const expandedText = JSON.stringify(expanded)
  assert.match(expandedText, /全局要点/, '默认展开，索引内容可见')
  assert.match(expandedText, /共 2 个范围/)
  const toggles = []
  walkTree(expanded, (node) => {
    if (node.type === 'button' && node.props['aria-controls'] === 'dsh-gezhi-memory-index') toggles.push(node)
  })
  assert.equal(toggles.length, 1)
  assert.equal(toggles[0].props['aria-expanded'], true, '默认展开')

  const states = [true, view, '', false, '', '', '', '', [], false, '', false]
  let index = 0
  const setters = {}
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const react = {
    createElement,
    Fragment: 'Fragment',
    useState: (initial) => {
      const at = index
      index += 1
      const value = states[at] === undefined ? (typeof initial === 'function' ? initial() : initial) : states[at]
      return [value, (next) => { setters[at] = typeof next === 'function' ? next(value) : next }]
    },
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: (fn) => fn,
  }
  const tree = loadClient({ react }).__test.HealthCard({ health })
  const text = JSON.stringify(tree)
  assert.match(text, /记忆索引/, '收起后标题还在')
  assert.match(text, /刷新索引/, '收起后仍保留刷新入口')
  assert.doesNotMatch(text, /全局要点/, '收起后不显示各范围索引内容')
  assert.doesNotMatch(text, /共 2 个范围/)
  let toggle = null
  walkTree(tree, (node) => {
    if (node.type === 'button' && node.props['aria-controls'] === 'dsh-gezhi-memory-index') toggle = node
  })
  assert.ok(toggle)
  assert.equal(toggle.props['aria-expanded'], false)
  toggle.props.onClick()
  assert.equal(setters[11], true, '再点一下从收起切回展开')
})
