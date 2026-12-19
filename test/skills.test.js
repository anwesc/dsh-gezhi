/**
 * 个人技能：frontmatter 解析、目录扫描、DSH skills provider 契约、目录监听与 ctx.inject 接线。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  REPO_SKILL_PROVIDER,
  REPO_SKILL_RANK,
  SkillFormatError,
  createRepoSkillProvider,
  parseSkillMarkdown,
  registerRepoSkills,
  scanRepoSkills,
} from '../src/skills.js'

const SKILL = [
  '---',
  'name: weekly-review',
  'description: 每周复盘时使用：先看 journal，再列三件最重要的事。',
  '---',
  '',
  '## 步骤',
  '',
  '1. 读 journal',
  '2. 列三件事',
  '',
].join('\n')

/** 给 frontmatter 追加字段（或替换已有的 description 行）。 */
function skillWith(lines) {
  return SKILL.replace('---\n\n## 步骤', `${lines}\n---\n\n## 步骤`)
}

function writeSkill(root, name, text = SKILL) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), text, 'utf8')
  return dir
}

function tempDir(t, prefix = 'personality-skills-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function waitFor(predicate, timeoutMs = 2500) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) return false
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return true
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('parseSkillMarkdown: 基本字段、正文、CRLF/BOM、默认调用权限', () => {
  const parsed = parseSkillMarkdown(`\uFEFF${SKILL.replace(/\n/g, '\r\n')}`, 'x/SKILL.md')
  assert.equal(parsed.name, 'weekly-review')
  assert.equal(parsed.description, '每周复盘时使用：先看 journal，再列三件最重要的事。')
  assert.deepEqual(parsed.invocation, { modelInvocable: true, userInvocable: true })
  assert.equal(parsed.path, 'x/SKILL.md')
  assert.equal(parsed.content, '## 步骤\n\n1. 读 journal\n2. 列三件事')
  assert.equal('whenToUse' in parsed, false)
})

test('parseSkillMarkdown: 引号、块标量、注释与调用开关', () => {
  const raw = [
    '---',
    'name: "quoted-name" # 注释',
    "description: 'it''s a single-quoted description'",
    'whenToUse: >',
    '  first line',
    '  second line',
    '',
    '  second paragraph',
    'metadata:',
    '  version: 1',
    'disable-model-invocation: yes',
    'user-invocable: "0"',
    '---',
    'body',
  ].join('\n')
  const parsed = parseSkillMarkdown(raw)
  assert.equal(parsed.name, 'quoted-name')
  assert.equal(parsed.description, "it's a single-quoted description")
  assert.equal(parsed.whenToUse, 'first line second line\n\nsecond paragraph')
  assert.deepEqual(parsed.invocation, { modelInvocable: false, userInvocable: false })
  assert.equal(parsed.content, 'body')

  const block = parseSkillMarkdown(
    ['---', 'name: block-desc', 'description: |', '  first', '  second', 'user-invocable: false', '---', 'body'].join('\n'),
  )
  assert.equal(block.description, 'first\nsecond')
  assert.deepEqual(block.invocation, { modelInvocable: true, userInvocable: false })

  const reverse = parseSkillMarkdown(
    ['---', 'name: reverse-flags', 'description: d', 'disable-model-invocation: false', 'user-invocable: true', '---', ''].join('\n'),
  )
  assert.deepEqual(reverse.invocation, { modelInvocable: true, userInvocable: true })
})

test('parseSkillMarkdown: 缺字段、坏名字、旧字段、坏布尔值都给出明确错误', () => {
  assert.throws(() => parseSkillMarkdown('hello'), (error) => error instanceof SkillFormatError && /第一行应为 ---/.test(error.message))
  assert.throws(() => parseSkillMarkdown('---\nname: x\ndescription: y\n'), /缺少结束的 ---/)
  assert.throws(() => parseSkillMarkdown('---\nname: only-name\n---\nbody'), /必须同时提供 name 和 description/)
  assert.throws(() => parseSkillMarkdown(SKILL.replace('name: weekly-review', 'name: Bad_Name')), /不合法/)
  assert.throws(() => parseSkillMarkdown(SKILL.replace('name: weekly-review', 'name: -leading')), /不合法/)
  assert.throws(() => parseSkillMarkdown(skillWith('disableModelInvocation: true')), /请改用 disable-model-invocation/)
  assert.throws(() => parseSkillMarkdown(skillWith('modelInvocable: false')), /请改用 disable-model-invocation/)
  assert.throws(() => parseSkillMarkdown(skillWith('disable-model-invocation: maybe')), /必须是布尔值/)
  assert.throws(() => parseSkillMarkdown(skillWith('user-invocable: "no')), /双引号没有闭合/)
})

test('scanRepoSkills: 目录包与扁平文件都能发现，README/隐藏文件/坏文件被跳过', (t) => {
  const base = tempDir(t)
  const root = join(base, 'skills')

  // 目录不存在 / 路径是文件都当作没有技能
  assert.deepEqual(scanRepoSkills(join(base, 'missing')), [])
  writeFileSync(join(base, 'plain.txt'), 'x', 'utf8')
  assert.deepEqual(scanRepoSkills(join(base, 'plain.txt')), [])

  mkdirSync(root, { recursive: true })
  const packageDir = writeSkill(root, 'weekly-review')
  writeFileSync(join(packageDir, 'notes.md'), '资源文件不是 SKILL.md\n', 'utf8')
  writeFileSync(join(root, 'flat-one.md'), SKILL.replace('name: weekly-review', 'name: flat-one'), 'utf8')
  writeSkill(root, 'broken', '---\nname: broken-one\n---\nno description\n')
  mkdirSync(join(root, 'readme-only'), { recursive: true })
  writeFileSync(join(root, 'readme-only', 'NOTES.md'), '没有 SKILL.md 的目录\n', 'utf8')
  const mismatchDir = writeSkill(root, 'mismatch-dir', SKILL.replace('name: weekly-review', 'name: by-frontmatter'))
  // 根 README 是说明，不是技能
  writeFileSync(join(root, 'README.md'), '# 说明\n', 'utf8')
  // 隐藏文件、非 md 文件、缺 SKILL.md 的目录
  writeFileSync(join(root, '.hidden.md'), SKILL.replace('name: weekly-review', 'name: hidden'), 'utf8')
  writeFileSync(join(root, 'ignore.txt'), 'x', 'utf8')
  mkdirSync(join(root, 'no-skill-file'), { recursive: true })
  writeFileSync(join(root, 'no-skill-file', 'NOTES.md'), 'x', 'utf8')

  const warnings = []
  const candidates = scanRepoSkills(root, { warn: (message) => warnings.push(message) })
  assert.deepEqual(candidates.map((candidate) => candidate.name), ['flat-one', 'by-frontmatter', 'weekly-review'])

  const packageSkill = candidates.find((candidate) => candidate.name === 'weekly-review')
  assert.deepEqual(packageSkill, {
    name: 'weekly-review',
    description: '每周复盘时使用：先看 journal，再列三件最重要的事。',
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'personality-repo',
    provider: REPO_SKILL_PROVIDER,
    rank: REPO_SKILL_RANK,
    locator: { path: join(packageDir, 'SKILL.md'), directory: packageDir },
    resourceBase: { kind: 'directory', path: packageDir },
    path: join(packageDir, 'SKILL.md'),
  })
  const flatSkill = candidates.find((candidate) => candidate.name === 'flat-one')
  assert.equal(flatSkill.locator.path, join(root, 'flat-one.md'))
  assert.equal(flatSkill.locator.directory, root)
  assert.deepEqual(flatSkill.resourceBase, { kind: 'directory', path: root })
  assert.equal(candidates.find((candidate) => candidate.name === 'by-frontmatter').locator.path, join(mismatchDir, 'SKILL.md'))

  // 坏文件和空 SKILL.md 各一条警告；其余跳过都是静默的
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /个人技能目录|技能文件/)
  assert.ok(warnings[0].includes(join(root, 'broken', 'SKILL.md')))
  assert.match(warnings[0], /description/)
})

test('createRepoSkillProvider: list/get 契约，get 每次现读，删除后返回 undefined', async (t) => {
  const dir = tempDir(t)
  const warnings = []
  const provider = createRepoSkillProvider({
    skillsDir: dir,
    watch: false,
    log: { warn: (message) => warnings.push(message) },
  })
  t.after(() => provider.dispose())
  assert.equal(provider.name, REPO_SKILL_PROVIDER)

  // 空目录：不缓存，下次重扫即可看到新增技能
  assert.deepEqual(await provider.list(), { candidates: [], complete: false })
  writeSkill(dir, 'weekly-review')
  const listed = await provider.list()
  assert.equal(listed.complete, false)
  assert.equal(listed.candidates.length, 1)
  const candidate = listed.candidates[0]
  assert.equal(candidate.name, 'weekly-review')

  const loaded = await provider.get(candidate)
  assert.equal(loaded.name, 'weekly-review')
  assert.equal(loaded.description, '每周复盘时使用：先看 journal，再列三件最重要的事。')
  assert.deepEqual(loaded.invocation, { modelInvocable: true, userInvocable: true })
  assert.equal(loaded.source, 'personality-repo')
  assert.equal(loaded.provider, REPO_SKILL_PROVIDER)
  assert.deepEqual(loaded.resourceBase, { kind: 'directory', path: join(dir, 'weekly-review') })
  assert.equal(loaded.path, join(dir, 'weekly-review', 'SKILL.md'))
  assert.equal(loaded.content, '## 步骤\n\n1. 读 journal\n2. 列三件事')
  assert.equal('whenToUse' in loaded, false)

  // 文件变了，同一个候选再 get 就能读到新内容（不依赖 invalidate）
  writeFileSync(
    join(dir, 'weekly-review', 'SKILL.md'),
    SKILL.replace('每周复盘时使用', '每周复盘时用（更新）').replace('1. 读 journal', '1. 读本周 journal'),
    'utf8',
  )
  const updated = await provider.get(candidate)
  assert.equal(updated.description, '每周复盘时用（更新）：先看 journal，再列三件最重要的事。')
  assert.equal(updated.content, '## 步骤\n\n1. 读本周 journal\n2. 列三件事')

  // 宽进：缺 locator 的候选直接 undefined
  assert.equal(await provider.get({}), undefined)
  assert.equal(await provider.get({ locator: {} }), undefined)
  assert.equal(await provider.get(null), undefined)

  // 取消
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(provider.list({ signal: controller.signal }), (error) => error.name === 'AbortError')
  await assert.rejects(provider.get(candidate, { signal: controller.signal }), (error) => error.name === 'AbortError')

  // 文件被删：get 返回 undefined 而不是抛错
  unlinkSync(join(dir, 'weekly-review', 'SKILL.md'))
  assert.equal(await provider.get(candidate), undefined)

  // 坏文件在 get 时明确抛 SkillFormatError（扫描时已被跳过，正常不会走到这里）
  writeFileSync(join(dir, 'weekly-review', 'SKILL.md'), '---\nname: weekly-review\n---\n', 'utf8')
  await assert.rejects(provider.get(candidate), (error) => error instanceof SkillFormatError && /description/.test(error.message))

  assert.deepEqual(warnings, [])
  provider.dispose()
  provider.dispose()
})

test('createRepoSkillProvider: 目录变化触发 invalidate，dispose 后停止', { timeout: 15000 }, async (t) => {
  const dir = tempDir(t)
  let invalidations = 0
  const provider = createRepoSkillProvider({
    skillsDir: dir,
    invalidate: () => {
      invalidations += 1
    },
    watchDebounceMs: 20,
  })
  t.after(() => provider.dispose())

  const first = await provider.list()
  assert.equal(typeof first.complete, 'boolean')
  assert.deepEqual(first.candidates, [])

  if (!first.complete) {
    // 平台不支持递归监听：complete=false 让注册表不缓存，下一次 list 重新扫描也能看到新技能
    writeSkill(dir, 'new-skill', SKILL.replace('name: weekly-review', 'name: new-skill'))
    const second = await provider.list()
    assert.equal(second.complete, false)
    assert.deepEqual(second.candidates.map((candidate) => candidate.name), ['new-skill'])
    return
  }

  // 新增技能文件 → invalidate
  writeSkill(dir, 'new-skill', SKILL.replace('name: weekly-review', 'name: new-skill'))
  assert.ok(await waitFor(() => invalidations > 0), '新增技能文件后应触发 invalidate')

  // 修改已有技能 → 再 invalidate
  const beforeUpdate = invalidations
  writeFileSync(
    join(dir, 'new-skill', 'SKILL.md'),
    SKILL.replace('name: weekly-review', 'name: new-skill').replace('每周复盘时使用', '改过的说明'),
    'utf8',
  )
  assert.ok(await waitFor(() => invalidations > beforeUpdate), '修改技能文件后应再次触发 invalidate')

  // 宽限期合并：一次写入不会立刻疯狂刷新（防抖窗口外最多只多来一两次，这里只验证不会无限触发）
  const settled = invalidations
  await sleep(200)
  assert.ok(invalidations - settled <= 2)

  // dispose 后不再触发
  const beforeDispose = invalidations
  provider.dispose()
  writeSkill(dir, 'after-dispose', SKILL.replace('name: weekly-review', 'name: after-dispose'))
  await sleep(200)
  assert.equal(invalidations, beforeDispose)
})

test('createRepoSkillProvider: 传入 signal 时 abort 也会停止监听', { timeout: 15000 }, async (t) => {
  const dir = tempDir(t)
  const controller = new AbortController()
  let invalidations = 0
  const provider = createRepoSkillProvider({
    skillsDir: dir,
    invalidate: () => {
      invalidations += 1
    },
    signal: controller.signal,
    watchDebounceMs: 20,
  })
  t.after(() => provider.dispose())

  const first = await provider.list()
  if (first.complete) {
    controller.abort()
    const before = invalidations
    writeSkill(dir, 'late-skill', SKILL.replace('name: weekly-review', 'name: late-skill'))
    await sleep(200)
    assert.equal(invalidations, before)
  } else {
    // 没有 watcher 时 abort 同样不应抛错
    controller.abort()
    assert.doesNotThrow(() => provider.dispose())
  }
})

test('registerRepoSkills: 用 ctx.inject(["skills"]) 注册 provider 工厂，服务缺失或注册失败只 warn', async (t) => {
  const dir = tempDir(t)
  writeSkill(dir, 'weekly-review')
  const infos = []
  const warnings = []
  const injected = []
  let factory
  const ctx = {
    inject(names, callback) {
      injected.push(names)
      callback({
        skills: {
          registerProvider(create) {
            factory = create
          },
        },
      })
    },
  }

  assert.equal(
    registerRepoSkills(ctx, {
      skillsDir: dir,
      log: { info: (message) => infos.push(message), warn: (message) => warnings.push(message) },
    }),
    true,
  )
  assert.deepEqual(injected, [['skills']])
  assert.equal(typeof factory, 'function')
  assert.match(infos.join('\n'), /个人技能已接入 skills 服务/)

  const controller = new AbortController()
  let invalidated = 0
  const provider = factory({ signal: controller.signal, invalidate: () => invalidated++ })
  t.after(() => provider.dispose())
  assert.equal(provider.name, REPO_SKILL_PROVIDER)
  const listed = await provider.list()
  assert.deepEqual(listed.candidates.map((candidate) => candidate.name), ['weekly-review'])
  const loaded = await provider.get(listed.candidates[0])
  assert.equal(loaded.name, 'weekly-review')
  assert.equal(warnings.length, 0)
  controller.abort()

  // 没有 ctx / 没有 inject：不起接入，也不抛错
  assert.equal(registerRepoSkills(null, { skillsDir: dir }), false)
  assert.equal(registerRepoSkills({}, { skillsDir: dir }), false)

  // skills 服务不存在（scope 里没有）：静默跳过
  const absentWarnings = []
  assert.equal(
    registerRepoSkills(
      { inject(names, callback) { callback({}) } },
      { skillsDir: dir, log: { warn: (message) => absentWarnings.push(message) } },
    ),
    true,
  )
  assert.deepEqual(absentWarnings, [])

  // ctx.inject 本身抛错（宿主太旧）：warn，返回 false
  const injectErrors = []
  assert.equal(
    registerRepoSkills(
      { inject() { throw new Error('namespace not injected') } },
      { skillsDir: dir, log: { warn: (message) => injectErrors.push(message) } },
    ),
    false,
  )
  assert.match(injectErrors[0], /无法接入 skills 服务/)
  assert.match(injectErrors[0], /namespace not injected/)

  // registerProvider 抛错（例如重名）：warn，不往外抛
  const registerErrors = []
  assert.equal(
    registerRepoSkills(
      { inject(names, callback) { callback({ skills: { registerProvider() { throw new Error('duplicate provider') } } }) } },
      { skillsDir: dir, log: { warn: (message) => registerErrors.push(message) } },
    ),
    true,
  )
  assert.match(registerErrors[0], /个人技能接入 skills 服务失败/)
  assert.match(registerErrors[0], /duplicate provider/)
})
