/**
 * 个人技能（<dataDir>/skills）：把「说明书」放进格·记忆仓库，跟着整仓迁移。
 *
 * 技能不是记忆：它不写 journal、不进 state/向量，也不走 persona_* 工具。
 * 这里只做一件事：把仓库里的 SKILL.md / <name>.md 注册成 DSH skills 服务的一个
 * provider，让模型通过原生的 skill 工具按需加载。没有第三方依赖，frontmatter 只解析
 * 技能常用的 YAML 子集（key: value、引号、| / > 多行块）。
 */
import { readdirSync, readFileSync, statSync, watch } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export const SKILLS_DIR_NAME = 'skills'
export const SKILLS_README_NAME = 'README.md'
/** 注册到 ctx.skills 的 provider 名字（重复注册会抛错，所以取一个专属名字）。 */
export const REPO_SKILL_PROVIDER = 'personality-repo'
/** 与 DSH 的 custom 目录同级：项目级（100/200）优先，用户全局（400/500）靠后。 */
export const REPO_SKILL_RANK = 300

const SOURCE = 'personality-repo'
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const LEGACY_INVOCATION_KEYS = [
  ['disableModelInvocation', 'disable-model-invocation'],
  ['modelInvocable', 'disable-model-invocation'],
  ['userInvocable', 'user-invocable'],
]

/** 一个技能文件格式不对（缺 frontmatter、缺字段、名字不合法等）。 */
export class SkillFormatError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SkillFormatError'
  }
}

export function isSkillName(value) {
  return typeof value === 'string' && SKILL_NAME_RE.test(value)
}

function scalarText(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

export function parseFrontmatterBoolean(data, key) {
  if (!Object.prototype.hasOwnProperty.call(data, key) || data[key] === undefined) return undefined
  const raw = data[key]
  if (typeof raw === 'boolean') return raw
  if (raw === 1 || raw === '1') return true
  if (raw === 0 || raw === '0') return false
  if (typeof raw === 'string') {
    switch (raw.trim().toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true
      case 'false':
      case 'no':
      case 'off':
        return false
      default:
        break
    }
  }
  throw new SkillFormatError(`frontmatter 字段 ${key} 必须是布尔值`)
}

function parseInvocation(data) {
  for (const [legacy, canonical] of LEGACY_INVOCATION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(data, legacy)) {
      throw new SkillFormatError(`frontmatter 字段 ${legacy} 不受支持，请改用 ${canonical}`)
    }
  }
  const disableModelInvocation = parseFrontmatterBoolean(data, 'disable-model-invocation')
  const userInvocable = parseFrontmatterBoolean(data, 'user-invocable')
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  }
}

/** 去掉 plain scalar 里「空白 + #」起的行内注释。 */
function stripPlainComment(value) {
  const match = /\s+#/.exec(value)
  return (match ? value.slice(0, match.index) : value).trim()
}

/** 单引号 / 双引号标量。只支持同一行的引号（多行引号值很少见，不支持会给出明确警告）。 */
function quotedScalar(text, key) {
  const quote = text[0]
  if (quote === '"') {
    let i = 1
    let escaped = false
    for (; i < text.length; i += 1) {
      const ch = text[i]
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') break
    }
    if (i >= text.length) throw new SkillFormatError(`frontmatter 字段 ${key} 的双引号没有闭合`)
    const tail = text.slice(i + 1).trim()
    if (tail && !tail.startsWith('#')) throw new SkillFormatError(`frontmatter 字段 ${key} 的引号后有多余内容`)
    try {
      const value = JSON.parse(text.slice(0, i + 1))
      return typeof value === 'string' ? value : String(value)
    } catch {
      throw new SkillFormatError(`frontmatter 字段 ${key} 的双引号转义不合法`)
    }
  }
  let i = 1
  while (i < text.length) {
    if (text[i] === "'") {
      if (text[i + 1] === "'") {
        i += 2
        continue
      }
      const tail = text.slice(i + 1).trim()
      if (tail && !tail.startsWith('#')) throw new SkillFormatError(`frontmatter 字段 ${key} 的引号后有多余内容`)
      return text.slice(1, i).replace(/''/g, "'")
    }
    i += 1
  }
  throw new SkillFormatError(`frontmatter 字段 ${key} 的单引号没有闭合`)
}

function blockScalar(lines, indicator) {
  const folded = indicator[0] === '>'
  let indent = Infinity
  for (const line of lines) {
    if (line.trim() === '') continue
    indent = Math.min(indent, /^[ \t]*/.exec(line)[0].length)
  }
  if (!Number.isFinite(indent)) indent = 0
  const rows = lines.map((line) => (line.trim() === '' ? '' : line.slice(indent)))
  while (rows.length > 0 && rows[0] === '') rows.shift()
  while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop()
  if (!folded) return rows.join('\n')
  const paragraphs = []
  let buffer = []
  for (const row of rows) {
    if (row === '') {
      if (buffer.length > 0) {
        paragraphs.push(buffer.join(' '))
        buffer = []
      }
      paragraphs.push('')
    } else {
      buffer.push(row.trim())
    }
  }
  if (buffer.length > 0) paragraphs.push(buffer.join(' '))
  return paragraphs.join('\n')
}

/**
 * 只解析 frontmatter 的顶层 key。嵌套结构（metadata、allowed-tools 列表等）对技能发现
 * 没有作用，会被跳过的缩进行吸收，不影响 name/description 等字段。
 */
function parseFrontmatter(headerLines) {
  const data = {}
  let i = 0
  while (i < headerLines.length) {
    const line = headerLines[i]
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      i += 1
      continue
    }
    if (/^[ \t]/.test(line)) {
      i += 1
      continue
    }
    const match = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (!match) {
      i += 1
      continue
    }
    const key = match[1]
    const rest = match[2].trim()
    i += 1
    const collected = []
    while (i < headerLines.length && (headerLines[i].trim() === '' || /^[ \t]/.test(headerLines[i]))) {
      collected.push(headerLines[i])
      i += 1
    }
    if (/^[|>][+-]?$/.test(rest)) {
      data[key] = blockScalar(collected, rest)
      continue
    }
    if (rest.startsWith('"') || rest.startsWith("'")) {
      data[key] = quotedScalar(rest, key)
      continue
    }
    const parts = []
    if (rest !== '') parts.push(stripPlainComment(rest))
    for (const extra of collected) {
      const trimmed = extra.trim()
      if (trimmed === '' || trimmed.startsWith('#')) continue
      parts.push(stripPlainComment(trimmed))
    }
    data[key] = parts.join(' ').trim()
  }
  return data
}

/**
 * 解析一个技能文件。
 * @param {string} raw 文件内容
 * @param {string} [filePath] 仅用于错误信息/返回的 path
 * @returns {{ name: string, description: string, whenToUse?: string, invocation: { modelInvocable: boolean, userInvocable: boolean }, path: string, content: string }}
 */
export function parseSkillMarkdown(raw, filePath = '<skill>') {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  if (lines[0] !== '---') throw new SkillFormatError('缺少 YAML frontmatter（文件第一行应为 ---）')
  let closing = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === '---') {
      closing = i
      break
    }
  }
  if (closing < 0) throw new SkillFormatError('frontmatter 缺少结束的 ---')
  const data = parseFrontmatter(lines.slice(1, closing))
  const name = scalarText(data.name)
  const description = scalarText(data.description)
  if (name === undefined || description === undefined) {
    throw new SkillFormatError('frontmatter 必须同时提供 name 和 description')
  }
  if (!isSkillName(name)) {
    throw new SkillFormatError(`技能名 "${name}" 不合法（只能是小写字母、数字和连字符）`)
  }
  const whenToUse = scalarText(data.whenToUse)
  const invocation = parseInvocation(data)
  return {
    name,
    description,
    ...(whenToUse !== undefined ? { whenToUse } : {}),
    invocation,
    path: filePath,
    content: lines.slice(closing + 1).join('\n').trim(),
  }
}

function statFile(file) {
  try {
    return statSync(file)
  } catch {
    return undefined
  }
}

function isFile(file) {
  return statFile(file)?.isFile() === true
}

function isDirectory(dir) {
  return statFile(dir)?.isDirectory() === true
}

/**
 * 扫描 <dataDir>/skills 一层：目录包 `<name>/SKILL.md` 或扁平 `<name>.md`。
 * 坏文件跳过并 warn；目录不存在返回空数组；读目录本身失败则抛出（交给 DSH 标成不完整、不缓存）。
 *
 * @param {string} skillsDir
 * @param {{ providerName?: string, warn?: (message: string) => void }} [options]
 */
export function scanRepoSkills(skillsDir, { providerName = REPO_SKILL_PROVIDER, warn } = {}) {
  const root = resolve(skillsDir)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const candidates = []
  for (const entry of sorted) {
    if (entry.name.startsWith('.')) continue
    let file
    let directory
    const flatFile = entry.isFile() || (entry.isSymbolicLink() && isFile(join(root, entry.name)))
    if (flatFile) {
      if (!entry.name.endsWith('.md')) continue
      // skills/README.md 是脚手架说明，不是技能（README 也不符合 kebab-case 技能名）。
      if (entry.name === SKILLS_README_NAME) continue
      file = join(root, entry.name)
      directory = root
    } else {
      directory = join(root, entry.name)
      file = join(directory, 'SKILL.md')
      if (!isFile(file)) continue
    }
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      warn?.(`[personality] 技能文件 ${file} 读取失败，已跳过：${error.message}`)
      continue
    }
    let parsed
    try {
      parsed = parseSkillMarkdown(raw, file)
    } catch (error) {
      warn?.(`[personality] 技能文件 ${file} 已跳过：${error.message}`)
      continue
    }
    candidates.push({
      name: parsed.name,
      description: parsed.description,
      ...(parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {}),
      invocation: parsed.invocation,
      source: SOURCE,
      provider: providerName,
      rank: REPO_SKILL_RANK,
      locator: { path: file, directory },
      resourceBase: { kind: 'directory', path: directory },
      path: file,
    })
  }
  return candidates
}

function abortError(signal) {
  const reason = signal?.reason
  if (reason instanceof Error) return reason
  const error = new Error(reason === undefined ? '操作已取消' : String(reason))
  error.name = 'AbortError'
  return error
}

/**
 * 创建一个 DSH skills provider。
 *
 * 目录变化会防抖后调用 control.invalidate()，让 skills 注册表丢掉 catalog 缓存；
 * 如果当前平台不支持递归 watch（例如 Linux 的 fs.watch），list() 返回 complete:false，
 * 注册表就不会缓存，每次查询都重新扫描，保证新增技能立即可见。
 *
 * @param {{
 *   skillsDir: string,
 *   providerName?: string,
 *   invalidate?: () => void,
 *   signal?: AbortSignal,
 *   watch?: boolean,
 *   watchDebounceMs?: number,
 *   log?: { warn?: (message: string) => void },
 * }} options
 */
export function createRepoSkillProvider({
  skillsDir,
  providerName = REPO_SKILL_PROVIDER,
  invalidate = () => {},
  signal,
  watch: watchEnabled = true,
  watchDebounceMs = 120,
  log,
} = {}) {
  const root = resolve(skillsDir)
  let closed = false
  let watcher = null
  let watchHealthy = false
  let timer = null
  let watchWarned = false

  const warnLog = (message) => {
    try {
      log?.warn?.(message)
    } catch {
      // 日志失败不能影响技能发现
    }
  }

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const fireInvalidate = () => {
    if (closed) return
    try {
      invalidate()
    } catch (error) {
      warnLog(`[personality] 个人技能目录已变化，但刷新技能目录失败：${error.message}`)
    }
  }

  const scheduleInvalidate = () => {
    if (closed) return
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      fireInvalidate()
    }, watchDebounceMs)
    timer.unref?.()
  }

  const closeWatcher = () => {
    const current = watcher
    watcher = null
    watchHealthy = false
    if (current) {
      try {
        current.close()
      } catch {
        // 已关闭 / 已失效的 watcher 直接丢弃
      }
    }
  }

  const openWatcher = () => {
    if (closed || !watchEnabled || watchHealthy) return
    if (!isDirectory(root)) return
    try {
      const next = watch(root, { recursive: true }, () => scheduleInvalidate())
      next.on('error', (error) => {
        if (closed || watcher !== next) return
        closeWatcher()
        if (!watchWarned) {
          watchWarned = true
          warnLog(`[personality] 个人技能目录监听失效（${error.message}）；之后每次查询都会重新读取。`)
        }
        fireInvalidate()
      })
      next.unref?.()
      watcher = next
      watchHealthy = true
    } catch (error) {
      watchHealthy = false
      if (!watchWarned) {
        watchWarned = true
        warnLog(`[personality] 无法监听个人技能目录 ${root}（${error.message}）；技能目录每次查询都会重新读取。`)
      }
    }
  }

  function dispose() {
    if (closed) return
    closed = true
    clearTimer()
    closeWatcher()
    signal?.removeEventListener?.('abort', dispose)
  }

  if (signal) {
    if (signal.aborted) dispose()
    else signal.addEventListener('abort', dispose, { once: true })
  }

  openWatcher()

  return {
    name: providerName,
    async list(options = {}) {
      const querySignal = options?.signal
      if (querySignal?.aborted) throw abortError(querySignal)
      if (!isDirectory(root)) {
        // 目录被删了：丢掉旧 watcher，下一次目录恢复时重新挂上并重新扫描。
        closeWatcher()
        return { candidates: [], complete: false }
      }
      if (watchEnabled) openWatcher()
      const candidates = scanRepoSkills(root, { providerName, warn: warnLog })
      if (querySignal?.aborted) throw abortError(querySignal)
      return { candidates, complete: watchEnabled && watchHealthy }
    },
    async get(candidate, options = {}) {
      const querySignal = options?.signal
      if (querySignal?.aborted) throw abortError(querySignal)
      const locator = candidate?.locator
      const file = locator?.path
      if (typeof file !== 'string' || file.length === 0) return undefined
      let raw
      try {
        raw = readFileSync(file, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' || error?.code === 'EISDIR') return undefined
        throw error
      }
      const parsed = parseSkillMarkdown(raw, file)
      const resourceBase = candidate.resourceBase ?? {
        kind: 'directory',
        path: locator.directory ?? dirname(file),
      }
      return {
        name: parsed.name,
        description: parsed.description,
        ...(parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {}),
        invocation: parsed.invocation,
        source: typeof candidate.source === 'string' ? candidate.source : SOURCE,
        provider: providerName,
        resourceBase,
        path: parsed.path,
        content: parsed.content,
      }
    },
    dispose,
  }
}

/**
 * 把个人技能 provider 接到 DSH 的 skills 服务上。
 * 用可选的 ctx.inject(['skills'])：宿主没有 skills 服务 / 旧版本 DSH 时什么都不做，
 * 不让技能接入成为插件启动的硬依赖。
 *
 * @param {object} ctx cordis 上下文
 * @param {{ skillsDir: string, log?: { info?: Function, warn?: Function }, watch?: boolean }} options
 * @returns {boolean} 是否已发起接入（skills 服务稍后才出现时由 ctx.inject 自己等待）
 */
export function registerRepoSkills(ctx, { skillsDir, log, watch: watchEnabled = true } = {}) {
  if (!ctx || typeof ctx.inject !== 'function') return false
  try {
    ctx.inject(['skills'], (scope) => {
      try {
        const skills = scope?.skills ?? scope?.get?.('skills')
        if (!skills || typeof skills.registerProvider !== 'function') return
        skills.registerProvider((control) =>
          createRepoSkillProvider({
            skillsDir,
            providerName: REPO_SKILL_PROVIDER,
            invalidate: control?.invalidate,
            signal: control?.signal,
            log,
            watch: watchEnabled,
          }),
        )
        log?.info?.(`[personality] 个人技能已接入 skills 服务：${join(skillsDir)}`)
      } catch (error) {
        log?.warn?.(`[personality] 个人技能接入 skills 服务失败（不影响其它功能）：${error.message}`)
      }
    })
  } catch (error) {
    log?.warn?.(`[personality] 无法接入 skills 服务（不影响其它功能）：${error.message}`)
    return false
  }
  return true
}
