/**
 * 设置页的后端：可移植设置写仓库的 <dataDir>/config/config.json，本机键写
 * $DSH_HOME/personality.json，并给客户端一个同源 JSON 接口。
 *
 * 约定与 qqbot-guard 一致：
 * - 路由 `GET/PUT /dsh-personality/config`，只接受本机回环来源；
 * - GET 返回「生效中的配置 + 默认值 + 运行状态 + 哪些键要重启」；
 * - PUT 只接受白名单里的键，写进配置文件后立刻热重载（重启才生效的键会在 UI 上标出来）。
 *
 * 为什么不让客户端直接读文件：客户端跑在浏览器里，没有 fs；而且写配置要原子、
 * 要校验类型，放在宿主侧做一次比在 UI 里散着做可靠。
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

import { resolveDataDir } from './config.js'
import { parseTimeWindow } from './proactive.js'
import { parseTargetScope } from './scope.js'
import { AXES, AXIS_LABELS, isAxis } from './traits.js'

/** 可配项白名单：类型、范围、（是否）重启生效。没列在这里的键，设置页改不了。 */
export const EDITABLE = {
  name: { type: 'string', maxLength: 32 },
  enabled: { type: 'boolean', restart: true },
  dataDir: { type: 'string', maxLength: 400, restart: true },
  deviceId: { type: 'string', maxLength: 80, restart: true },
  userName: { type: 'string', maxLength: 40 },
  'ui.theme': { type: 'string', maxLength: 20 },
  debug: { type: 'boolean' },
  'journal.git': { type: 'boolean', restart: true },
  'journal.push': { type: 'boolean' },
  'journal.remote': { type: 'string', maxLength: 400, restart: true },
  'journal.pullTimeoutMs': { type: 'number', min: 1000, max: 300_000 },
  'journal.commitDebounceMs': { type: 'number', min: 0, max: 120_000 },
  'journal.commitIntervalMinutes': { type: 'number', min: 0, max: 1440 },
  'journal.pushDebounceMs': { type: 'number', min: 0, max: 3_600_000 },
  'journal.recordMessages': { type: 'boolean', restart: true },
  'mood.debounceMs': { type: 'number', min: 0, max: 120_000 },
  'mood.halfLifeHours': { type: 'number', min: 1, max: 72 },
  'bond.autoGrow': { type: 'boolean' },
  'bond.minTurnsPerLevel': { type: 'number', min: 0, max: 1000 },
  'bond.minDaysPerLevel': { type: 'number', min: 0, max: 365 },
  'prompt.maxChars': { type: 'number', min: 200, max: 8000 },
  'prompt.userMaxChars': { type: 'number', min: 0, max: 4000 },
  'prompt.custom': { type: 'string', maxLength: 500 },
  'background.enabled': { type: 'boolean' },
  'background.maxPerDay': { type: 'number', min: 0, max: 100, integer: true },
  'userReview.enabled': { type: 'boolean' },
  'userReview.maxPerDay': { type: 'number', min: 0, max: 50, integer: true },
  'userReview.everyTurns': { type: 'number', min: 0, max: 500 },
  'userReview.idleMinutes': { type: 'number', min: 0, max: 1440 },
  'userReview.pruneEnabled': { type: 'boolean' },
  'userReview.pruneStaleDays': { type: 'number', min: 0, max: 3650 },
  'growthReview.enabled': { type: 'boolean' },
  'growthReview.maxPerDay': { type: 'number', min: 0, max: 10, integer: true },
  'growthReview.everyTurns': { type: 'number', min: 0, max: 500 },
  'growthReview.idleMinutes': { type: 'number', min: 0, max: 1440 },
  'memory.halfLifeDays': { type: 'number', min: 1, max: 365 },
  'memory.indexMaxChars': { type: 'number', min: 40, max: 4000 },
  'memory.globalMaxChars': { type: 'number', min: 40, max: 4000 },
  'memory.strongThreshold': { type: 'number', min: 0.05, max: 1 },
  'memory.hideBelow': { type: 'number', min: 0, max: 0.99 },
  'memory.foldAfterDays': { type: 'number', min: 0, max: 3650 },
  'memory.foldBelowStrength': { type: 'number', min: 0.05, max: 1 },
  'memory.foldMinGroup': { type: 'number', min: 2, max: 50 },
  'memory.foldEveryTurns': { type: 'number', min: 0, max: 1000 },
  'memory.loopEveryTurns': { type: 'number', min: 0, max: 1000 },
  'memory.weakRecallHours': { type: 'number', min: 0, max: 720 },
  'memory.nudgeEnabled': { type: 'boolean' },
  'memory.nudgeCooldownMinutes': { type: 'number', min: 0, max: 1440 },
  'memory.nudgeRecentWriteHours': { type: 'number', min: 0, max: 720 },
  'memory.nudgeMaxPerSession': { type: 'number', min: 0, max: 50 },
  'memory.autoObservation': { type: 'boolean' },
  'memory.autoDefrag': { type: 'boolean' },
  'memory.autoLinkNeighbors': { type: 'number', min: 0, max: 10 },
  'memory.gateEnabled': { type: 'boolean' },
  'memory.gateMinConfidence': { type: 'number', min: 0, max: 1 },
  'memory.recallEnabled': { type: 'boolean', restart: true },
  'memory.recallMaxLines': { type: 'number', min: 0, max: 6 },
  'memory.embedding.enabled': { type: 'boolean', restart: true },
  'memory.embedding.baseUrl': { type: 'string', maxLength: 300, restart: true },
  'memory.embedding.model': { type: 'string', maxLength: 120, restart: true },
  'memory.embedding.dims': { type: 'number', min: 0, max: 4096 },
  'memory.embedding.timeoutMs': { type: 'number', min: 1000, max: 60_000 },
  'proactive.enabled': { type: 'boolean' },
  'proactive.minMinutes': { type: 'number', min: 0, max: 1440 },
  'proactive.maxMinutes': { type: 'number', min: 0, max: 1440 },
  'proactive.quietMinutes': { type: 'number', min: 0, max: 1440 },
  'proactive.maxPerSession': { type: 'number', min: 0, max: 50 },
  'proactive.maxPerDay': { type: 'number', min: 0, max: 100, integer: true },
  'proactive.timeWindow': {
    type: 'string',
    maxLength: 200,
    validate: (value) => {
      const parsed = parseTimeWindow(value)
      return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, error: parsed.error }
    },
  },
  'proactive.cooldownSeconds': { type: 'number', min: 0, max: 3600 },
  'proactive.minStrength': { type: 'number', min: 0, max: 1 },
  'proactive.rementionDays': { type: 'number', min: 0, max: 365 },
  'proactive.sessionTtlDays': { type: 'number', min: 0, max: 365 },
  'worklog.enabled': { type: 'boolean', restart: true },
  'worklog.minActions': { type: 'number', min: 1, max: 12 },
  'worklog.digestRetainDays': { type: 'number', min: 0, max: 3650 },
  'episode.enabled': { type: 'boolean', restart: true },
  'episode.gapMinutes': { type: 'number', min: 1, max: 240 },
  'distill.enabled': { type: 'boolean', restart: true },
  'distill.idleMinutes': { type: 'number', min: 1, max: 240 },
  // distill.minCandidates / maxPerRun 是内部参数：配置文件能写，设置页不给，避免把巩固调乱

  'distill.maxPerDay': { type: 'number', min: 0, max: 10, integer: true },
  'basis.enabled': { type: 'boolean', restart: true },
  'basis.maxPerDay': { type: 'number', min: 0, max: 100, integer: true },
  'basis.checkMinutes': { type: 'number', min: 0, max: 1440 },
  'basis.maxReviews': { type: 'number', min: 0, max: 5 },
}

const CONFIG_PATH = '/dsh-personality/config'
export const RENAME_PATH = '/dsh-personality/rename'
const SESSION_PATH = '/dsh-personality/session'
const GRAPH_PATH = '/dsh-personality/graph'
const USER_MODEL_PATH = '/dsh-personality/user-model'
const TRAITS_PATH = '/dsh-personality/traits'
export const MEMORY_INDEX_PATH = '/dsh-personality/memory-index'
export const BACKGROUND_MODEL_PATH = '/dsh-personality/background-model'
const BODY_LIMIT_BYTES = 64 * 1024
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function restartKeys() {
  return Object.entries(EDITABLE)
    .filter(([, rule]) => rule.restart)
    .map(([key]) => key)
}

/** 默认值与当前值都只挑白名单里的键，避免把内部字段（seed/dshHome）漏给 UI。 */
export function pickEditable(config = {}) {
  const out = {}
  for (const key of Object.keys(EDITABLE)) {
    const value = readPath(config, key)
    if (value !== undefined) writePath(out, key, value)
  }
  return out
}

function readPath(object, path) {
  let cursor = object
  for (const part of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    cursor = cursor[part]
  }
  return cursor
}

function writePath(object, path, value) {
  const parts = path.split('.')
  let cursor = object
  for (const part of parts.slice(0, -1)) {
    if (!isPlain(cursor[part])) cursor[part] = {}
    cursor = cursor[part]
  }
  cursor[parts[parts.length - 1]] = value
  return object
}

/** 把客户端发来的嵌套 patch 摊平成 [key, value]，未知键直接拒绝（比静默丢弃好排查）。 */
export function flattenPatch(patch, prefix = '', out = [], unknown = []) {
  if (!isPlain(patch)) return { entries: out, unknown }
  for (const [key, value] of Object.entries(patch)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (isPlain(value)) {
      flattenPatch(value, path, out, unknown)
    } else if (EDITABLE[path]) {
      out.push([path, value])
    } else {
      unknown.push(path)
    }
  }
  return { entries: out, unknown }
}

/** 类型与范围校验；数字会被夹到区间里（UI 的 min/max 只是第一道防线）。 */
export function sanitizePatch(patch) {
  const { entries, unknown } = flattenPatch(patch)
  if (unknown.length) return { ok: false, error: `不认识的配置项：${unknown.join('、')}` }
  if (!entries.length) return { ok: false, error: '没有可保存的改动' }
  const nested = {}
  for (const [key, raw] of entries) {
    const rule = EDITABLE[key]
    if (rule.type === 'boolean') {
      if (typeof raw !== 'boolean') return { ok: false, error: `${key} 需要 true / false` }
      writePath(nested, key, raw)
      continue
    }
    if (rule.type === 'string') {
      if (typeof raw !== 'string') return { ok: false, error: `${key} 需要字符串` }
      const value = raw.trim()
      if (value.length > (rule.maxLength ?? 400)) return { ok: false, error: `${key} 太长` }
      if (rule.validate) {
        const checked = rule.validate(value)
        if (!checked.ok) return { ok: false, error: `${key}：${checked.error}` }
        writePath(nested, key, checked.value)
        continue
      }
      writePath(nested, key, value)
      continue
    }
    if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) {
      return { ok: false, error: `${key} 需要数字` }
    }
    const value = Number(raw)
    if (!Number.isFinite(value)) return { ok: false, error: `${key} 需要数字` }
    if (rule.integer && !Number.isInteger(value)) return { ok: false, error: `${key} 需要整数` }
    writePath(nested, key, Math.min(rule.max, Math.max(rule.min, value)))
  }
  return { ok: true, patch: nested }
}

/**
 * 存储仓库保存前先落地校验：路径要能创建、得是目录。
 * 不校验的话，写错的路径要等重启时才炸；这里提前给出 400 和原因。
 */
export function validateDataDir(value, env = process.env) {
  try {
    const dir = resolveDataDir(value, env)
    mkdirSync(dir, { recursive: true })
    if (!statSync(dir).isDirectory()) return { ok: false, error: `存储仓库不是目录：${dir}` }
    const entries = readdirSync(dir)
    if (entries.length > 0) {
      // 已有目录必须先像一个格·记忆仓库，避免把普通目录 init 成仓库后整目录被提交
      const marker = ['journal', 'PERSONA.md', 'config'].some((name) => entries.includes(name))
        || (() => {
          try {
            return readFileSync(join(dir, 'README.md'), 'utf8').includes('格·记忆')
          } catch {
            return false
          }
        })()
      if (!marker) {
        return { ok: false, error: '存储仓库目录不是空目录，也不像格·记忆仓库；请换一个空目录或已有仓库' }
      }
    }
    return { ok: true, path: dir }
  } catch (error) {
    return { ok: false, error: `存储仓库路径不可用：${error?.message ?? error}` }
  }
}

export function readConfigFile(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return isPlain(parsed) ? parsed : {}
  } catch (error) {
    if (error?.code === 'ENOENT') return {}
    throw new Error(`读取配置失败：${error.message}`)
  }
}

export function writeConfigFile(file, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`
  mkdirSync(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.persona.${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
}

/** 文件里只追加 patch，不把默认值写进去——以后改默认值，没动过的键还能跟着变。 */
export function mergeIntoFile(file, patch) {
  const current = readConfigFile(file)
  const merged = deepMerge(current, patch)
  writeConfigFile(file, merged)
  return merged
}

function deepMerge(base, patch) {
  const out = { ...base }
  for (const [key, value] of Object.entries(patch ?? {})) {
    out[key] = isPlain(value) && isPlain(base?.[key]) ? deepMerge(base[key], value) : value
  }
  return out
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(value))
}

function readBody(request, limit = BODY_LIMIT_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function loopbackAuthority(hostHeader) {
  const host = String(hostHeader ?? '').toLowerCase()
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1)
  return host.split(':')[0]
}

function isLoopbackAuthority(hostHeader) {
  const host = loopbackAuthority(hostHeader)
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]'
}

/** 只信本机回环：DSH 的桌面/网页壳都从 127.0.0.1 发请求。 */
export function isSameOrigin(request, strict = false) {
  try {
    const origin = request?.headers?.origin
    const hostHeader = request?.headers?.host ?? ''
    // 桌面壳的自定义协议不参与浏览器同源策略，保持原来放行
    if (origin && new URL(origin).protocol === 'dsh-app:') return true
    // Host 本身必须是回环：防止 DNS rebinding 把 evil.example 指向 127.0.0.1 后冒充同源
    if (!isLoopbackAuthority(hostHeader)) return false
    if (!origin) return true
    const url = new URL(origin)
    if (!isLoopbackAuthority(url.host)) return false
    if (strict) {
      const protocol = request.socket?.encrypted ? 'https:' : 'http:'
      return url.origin === new URL(`${protocol}//${hostHeader}`).origin
    }
    return loopbackAuthority(url.host) === loopbackAuthority(hostHeader)
  } catch {
    return false
  }
}

export function configSnapshot({ file, config, defaults, status = {}, overridden = [] }) {
  return {
    file,
    config: pickEditable(config),
    defaults: pickEditable(defaults),
    restart: restartKeys(),
    overridden,
    status,
  }
}

/**
 * 注册设置页接口。`reload()` 在写盘后调用，把新配置合进运行中的 cfg。
 * @returns {boolean} 宿主有没有注入能力
 */
export function installSettingsApi(
  ctx,
  { file, save, onSaved, getConfig, getDefaults, reload, status, overridden, preview, usage, rename, log } = {},
) {
  if (typeof ctx?.inject !== 'function') return false
  const currentFile = () => (typeof file === 'function' ? file() : file)
  // reload 会原地更新配置；只保留启动时需重启的标量值，不写配置文件。
  const startup = getConfig()
  const restartBaseline = Object.fromEntries(restartKeys().map(key => [key, readPath(startup, key)]))
  const snapshot = () => {
    let previewValue
    if (typeof preview === 'function') {
      try {
        previewValue = preview()
      } catch (error) {
        log?.warn?.(`[personality] 生成提示词预览失败：${error.message}`)
      }
    }
    let usageValue = null
    try {
      usageValue = usage?.() ?? null
    } catch (error) {
      log?.warn?.(`[personality] 读取后台用量失败：${error?.message ?? error}`)
    }
    const base = {
      usage: usageValue,
      restartBaseline,
      ...configSnapshot({
      file: currentFile(),
      config: getConfig(),
      defaults: getDefaults(),
      status: typeof status === 'function' ? status() : status,
      overridden: typeof overridden === 'function' ? overridden() : overridden,
      }),
    }
    return previewValue === undefined ? base : { ...base, preview: previewValue }
  }

  const handle = async (request, response) => {
    if (!isSameOrigin(request)) return sendJson(response, 403, { error: '来源不被信任（只允许本机）' })
    const method = String(request?.method ?? 'GET').toUpperCase()
    try {
      if (method === 'GET') return sendJson(response, 200, snapshot())
      if (method === 'PUT' || method === 'POST') {
        if (!currentFile() && typeof save !== 'function') return sendJson(response, 400, { error: '没有可写的配置文件' })
        const parsed = JSON.parse(await readBody(request))
        const checked = sanitizePatch(parsed)
        if (!checked.ok) return sendJson(response, 400, { error: checked.error })
        if (Object.prototype.hasOwnProperty.call(checked.patch, 'dataDir')) {
          const dir = validateDataDir(checked.patch.dataDir)
          if (!dir.ok) return sendJson(response, 400, { error: dir.error })
        }
        let written
        if (typeof save === 'function') written = save(checked.patch)
        else {
          mergeIntoFile(currentFile(), checked.patch)
          written = [currentFile()]
        }
        reload?.()
        const files = Array.isArray(written) ? written.filter(Boolean) : []
        log?.info?.(`[personality] 设置页已保存：${files.length ? files.join('、') : currentFile()}`)
        try {
          onSaved?.(checked.patch, files)
        } catch (error) {
          log?.warn?.(`[personality] 设置保存后的钩子失败：${error.message}`)
        }
        return sendJson(response, 200, snapshot())
      }
      return sendJson(response, 405, { error: '不支持的方法' })
    } catch (error) {
      log?.warn?.(`[personality] 配置请求失败：${error.message}`)
      return sendJson(response, 400, { error: String(error?.message ?? error) })
    }
  }

  const handleRename = async (request, response) => {
    if (!isSameOrigin(request, true)) return sendJson(response, 403, { error: '只允许同源请求' })
    if (request.method !== 'POST') return sendJson(response, 405, { error: '不支持的方法' })
    let body
    try {
      body = JSON.parse(await readBody(request))
    } catch {
      return sendJson(response, 400, { error: '请求体过大或 JSON 格式错误' })
    }
    try {
      const result = rename(body?.name)
      return sendJson(response, result.error ? 400 : 200, result)
    } catch (error) {
      log?.warn?.(`[personality] 改名失败：${error.message}`)
      return sendJson(response, 500, { error: '改名失败，请检查格·记忆日志是否可写。' })
    }
  }

  ctx.inject(['webServer'], (host) => {
    const server = host?.webServer
    if (!server || typeof server.register !== 'function') {
      log?.warn?.('[personality] webServer 不可用，设置页接口没挂上')
      return
    }
    const mount = () => {
      const dispose = server.register({ kind: 'exact', path: CONFIG_PATH, handler: handle })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 宿主卸载时路由可能已经没了 */
        }
      }
    }
    if (typeof host.effect === 'function') host.effect(mount, 'personality: settings api')
    else mount()
    if (rename) {
      const mountRename = () => server.register({ kind: 'exact', path: RENAME_PATH, handler: handleRename })
      if (typeof host.effect === 'function') host.effect(mountRename, 'personality: rename api')
      else mountRename()
    }
  })
  return true
}

export { CONFIG_PATH as SETTINGS_PATH, SESSION_PATH, GRAPH_PATH }

/**
 * 注册会话内开关接口：`GET /dsh-personality/session?sessionId=…` 读状态，
 * `POST {action, sessionId}` 改状态（on / off / clear / workspace-on / workspace-off）。
 *
 * 设置面板没有自己的会话 id，缺省时用「最近说过话的活跃会话」代理；
 * 浏览器里的 chip 每次都显式带 sessionId。
 */
export function installSessionApi(ctx, { gate, resolveAgent, globalEnabled = () => true, log } = {}) {
  if (typeof ctx?.inject !== 'function' || !gate || typeof resolveAgent !== 'function') return false
  const cwdOf = (agent) => agent?.session?.header?.cwd
  const describe = (agent) => ({ ok: true, ...gate.describe(agent.id, globalEnabled(), cwdOf(agent)) })

  const handle = async (request, response) => {
    if (!isSameOrigin(request)) return sendJson(response, 403, { error: '来源不被信任（只允许本机）' })
    const method = String(request?.method ?? 'GET').toUpperCase()
    try {
      if (method === 'GET') {
        const url = new URL(String(request?.url ?? '/'), 'http://localhost')
        const agent = resolveAgent(url.searchParams.get('sessionId') ?? undefined)
        if (!agent) return sendJson(response, 200, { ok: false, reason: 'no-session' })
        return sendJson(response, 200, describe(agent))
      }
      if (method === 'POST') {
        const body = JSON.parse((await readBody(request)) || '{}')
        const agent = resolveAgent(typeof body?.sessionId === 'string' ? body.sessionId : undefined)
        if (!agent) return sendJson(response, 200, { ok: false, reason: 'no-session' })
        const action = String(body?.action ?? '')
        if (action === 'on' || action === 'off') {
          gate.setOverride(agent.id, action === 'on')
        } else if (action === 'clear') {
          gate.clearOverride(agent.id)
        } else if (action === 'workspace-on' || action === 'workspace-off') {
          if (!gate.setWorkspace(cwdOf(agent), action === 'workspace-off')) {
            return sendJson(response, 400, { error: '这个会话没有工作区目录' })
          }
        } else {
          return sendJson(response, 400, { error: `不认识的操作：${JSON.stringify(action)}` })
        }
        return sendJson(response, 200, describe(agent))
      }
      return sendJson(response, 405, { error: '不支持的方法' })
    } catch (error) {
      log?.warn?.(`[personality] 会话开关请求失败：${error.message}`)
      return sendJson(response, 400, { error: String(error?.message ?? error) })
    }
  }

  ctx.inject(['webServer'], (host) => {
    const server = host?.webServer
    if (!server || typeof server.register !== 'function') {
      log?.warn?.('[personality] webServer 不可用，会话内开关没挂上')
      return
    }
    const mount = () => {
      const dispose = server.register({ kind: 'exact', path: SESSION_PATH, handler: handle })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 宿主卸载时路由可能已经没了 */
        }
      }
    }
    if (typeof host.effect === 'function') host.effect(mount, 'personality: session api')
    else mount()
  })
  return true
}

/**
 * 注册记忆图谱接口：`GET /dsh-personality/graph` 每次现算，前端点「刷新」就重读。
 * 数据量小（最多 150 个节点），不值得缓存，也就不会画出过期的图。
 */
export function installGraphApi(ctx, { getGraph, log } = {}) {
  if (typeof ctx?.inject !== 'function' || typeof getGraph !== 'function') return false
  const handle = async (request, response) => {
    if (!isSameOrigin(request)) return sendJson(response, 403, { error: '来源不被信任（只允许本机）' })
    if (String(request?.method ?? 'GET').toUpperCase() !== 'GET') {
      return sendJson(response, 405, { error: '不支持的方法' })
    }
    try {
      return sendJson(response, 200, getGraph())
    } catch (error) {
      log?.warn?.(`[personality] 图谱请求失败：${error.message}`)
      return sendJson(response, 400, { error: String(error?.message ?? error) })
    }
  }
  ctx.inject(['webServer'], (host) => {
    const server = host?.webServer
    if (!server || typeof server.register !== 'function') {
      log?.warn?.('[personality] webServer 不可用，记忆图谱没挂上')
      return
    }
    const mount = () => {
      const dispose = server.register({ kind: 'exact', path: GRAPH_PATH, handler: handle })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 宿主卸载时路由可能已经没了 */
        }
      }
    }
    if (typeof host.effect === 'function') host.effect(mount, 'personality: graph api')
    else mount()
  })
  return true
}


/**
 * 注册用户模型接口：`GET /dsh-personality/user-model` 读观察与用户页，
 * `POST` 用 drop-observation / clear-observations / forget-page 删除，或用 review 立刻整理一次观察。
 * 删除也走事件（observation-drop / observation-clear / forget），
 * 所以「删了」在 journal 里有痕，重放能重建——不是偷偷改文件。
 */
export function installUserModelApi(ctx, { getModel, dropObservation, clearObservations, forgetPage, review, log } = {}) {
  if (typeof ctx?.inject !== 'function' || typeof getModel !== 'function') return false
  const handle = async (request, response) => {
    if (!isSameOrigin(request)) return sendJson(response, 403, { error: '来源不被信任（只允许本机）' })
    const method = String(request?.method ?? 'GET').toUpperCase()
    try {
      if (method === 'GET') return sendJson(response, 200, { ok: true, ...getModel() })
      if (method === 'POST') {
        const body = JSON.parse((await readBody(request)) || '{}')
        const action = String(body?.action ?? '')
        if (action === 'drop-observation') {
          const key = typeof body?.key === 'string' ? body.key.trim() : ''
          if (!key) return sendJson(response, 400, { error: '缺少 key' })
          dropObservation?.(key)
        } else if (action === 'clear-observations') {
          clearObservations?.()
        } else if (action === 'forget-page') {
          const path = typeof body?.path === 'string' ? body.path.trim() : ''
          if (!path) return sendJson(response, 400, { error: '缺少 path' })
          forgetPage?.(path)
        } else if (action === 'review') {
          if (typeof review !== 'function') {
            return sendJson(response, 503, { error: '当前没有可用的用户模型整理功能' })
          }
          const result = await review()
          if (!result?.ok) {
            return sendJson(response, result?.code === 'busy' ? 409 : 503, {
              error: result?.reason ?? '整理失败',
              ...getModel(),
            })
          }
          return sendJson(response, 200, { ok: true, message: result.message, review: result, ...getModel() })
        } else {
          return sendJson(response, 400, { error: `不认识的操作：${JSON.stringify(action)}` })
        }
        return sendJson(response, 200, { ok: true, ...getModel() })
      }
      return sendJson(response, 405, { error: '不支持的方法' })
    } catch (error) {
      log?.warn?.(`[personality] 用户模型请求失败：${error.message}`)
      return sendJson(response, 400, { error: String(error?.message ?? error) })
    }
  }
  ctx.inject(['webServer'], (host) => {
    const server = host?.webServer
    if (!server || typeof server.register !== 'function') {
      log?.warn?.('[personality] webServer 不可用，用户模型管理没挂上')
      return
    }
    const mount = () => {
      const dispose = server.register({ kind: 'exact', path: USER_MODEL_PATH, handler: handle })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 宿主卸载时路由可能已经没了 */
        }
      }
    }
    if (typeof host.effect === 'function') host.effect(mount, 'personality: user model api')
    else mount()
  })
  return true
}

/**
 * 注册性格轴开关接口：`POST /dsh-personality/traits` 只收 `{ action:'pin', axis, pinned }`。
 * 落一条 pin 事件进 journal，重放后生效——不直接改 state 文件，和对话里的 persona_pin 同一条路。
 */
export function installTraitsApi(ctx, { pin, log } = {}) {
  if (typeof ctx?.inject !== 'function' || typeof pin !== 'function') return false
  const handle = async (request, response) => {
    if (!isSameOrigin(request)) return sendJson(response, 403, { error: '来源不被信任（只允许本机）' })
    const method = String(request?.method ?? 'GET').toUpperCase()
    try {
      if (method !== 'POST') return sendJson(response, 405, { error: '不支持的方法' })
      const body = JSON.parse((await readBody(request)) || '{}')
      const action = String(body?.action ?? '')
      if (action !== 'pin') return sendJson(response, 400, { error: `不认识的操作：${JSON.stringify(action)}` })
      const axis = typeof body?.axis === 'string' ? body.axis.trim() : ''
      if (!isAxis(axis)) return sendJson(response, 400, { error: `没有这根轴：${axis || '(空)'}。可选 ${AXES.join(' / ')}` })
      if (typeof body?.pinned !== 'boolean') return sendJson(response, 400, { error: 'pinned 必须是 true 或 false' })
      pin(axis, body.pinned)
      return sendJson(response, 200, {
        ok: true,
        axis,
        pinned: body.pinned,
        message: `${AXIS_LABELS[axis]}已${body.pinned ? '固定' : '解固'}。`,
      })
    } catch (error) {
      log?.warn?.(`[personality] 性格轴开关失败：${error.message}`)
      return sendJson(response, 400, { error: String(error?.message ?? error) })
    }
  }
  ctx.inject(['webServer'], (host) => {
    const server = host?.webServer
    if (!server || typeof server.register !== 'function') {
      log?.warn?.('[personality] webServer 不可用，性格轴开关没挂上')
      return
    }
    const mount = () => {
      const dispose = server.register({ kind: 'exact', path: TRAITS_PATH, handler: handle })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 宿主卸载时路由可能已经没了 */
        }
      }
    }
    if (typeof host.effect === 'function') host.effect(mount, 'personality: traits api')
    else mount()
  })
  return true
}

/**
 * 注册后台模型偏好接口：`GET /dsh-personality/background-model` 读当前选择与可选模型；
 * `POST` 传 `{ model, reasoningEffort? }` 改 DSH 的 auxiliary-model-gezhi-background 偏好行。
 * 只做参数形状校验与可用模型校验，真正的写入交给宿主 configEditor，由它负责 reconcile 与回滚。
 */
export function installBackgroundModelApi(ctx, { read, save, log } = {}) {
  if (typeof ctx?.inject !== 'function' || typeof read !== 'function' || typeof save !== 'function') return false
  const handle = async (request, response) => {
    if (!isSameOrigin(request)) return sendJson(response, 403, { error: '来源不被信任（只允许本机）' })
    const method = String(request?.method ?? 'GET').toUpperCase()
    try {
      if (method === 'GET') return sendJson(response, 200, await read())
      if (method !== 'POST') return sendJson(response, 405, { error: '不支持的方法' })
      const body = JSON.parse((await readBody(request)) || '{}')
      const saved = await save(body)
      return sendJson(response, 200, { ok: true, saved: true, ...saved })
    } catch (error) {
      log?.warn?.(`[personality] 后台模型设置失败：${error.message}`)
      return sendJson(response, 400, { error: String(error?.message ?? error) })
    }
  }
  ctx.inject(['webServer'], (host) => {
    const server = host?.webServer
    if (!server || typeof server.register !== 'function') {
      log?.warn?.('[personality] webServer 不可用，后台模型设置接口没挂上')
      return
    }
    const mount = () => {
      const dispose = server.register({ kind: 'exact', path: BACKGROUND_MODEL_PATH, handler: handle })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 宿主卸载时路由可能已经没了 */
        }
      }
    }
    if (typeof host.effect === 'function') host.effect(mount, 'personality: background model api')
    else mount()
  })
  return true
}

/**
 * 注册记忆索引接口：`GET /dsh-personality/memory-index` 返回全局 + 各工作区的索引视图；
 * POST 支持 `organize`（只整理指定范围，经 consolidation 落成 fold 事件）、
 * `set-index`（用户自选该范围要进索引的页；manual:true 的空数组 = 清空自选索引，
 * 不带 manual 的空数组 = 恢复自动）和
 * `forget-scope`（删掉某个工作区的全部记忆）。都是事件，重放能重建。
 */
export function installMemoryApi(ctx, { getView, organize, setIndex, forgetScope, log } = {}) {
  if (typeof ctx?.inject !== 'function' || typeof getView !== 'function') return false
  const handle = async (request, response) => {
    if (!isSameOrigin(request)) return sendJson(response, 403, { error: '来源不被信任（只允许本机）' })
    const method = String(request?.method ?? 'GET').toUpperCase()
    try {
      if (method === 'GET') return sendJson(response, 200, { ok: true, ...getView() })
      if (method === 'POST') {
        const body = JSON.parse((await readBody(request)) || '{}')
        const action = String(body?.action ?? '')
        if (action !== 'organize' && action !== 'set-index' && action !== 'forget-scope') {
          return sendJson(response, 400, { error: `不认识的操作：${JSON.stringify(action)}` })
        }
        const target = parseTargetScope(body?.scope, body?.workspace)
        if (!target) {
          if (String(body?.scope ?? '') === 'workspace' && !String(body?.workspace ?? '').trim()) {
            return sendJson(response, 400, { error: '缺少 workspace：清理某个工作区时要说明是哪一个' })
          }
          return sendJson(response, 400, { error: 'scope 必须是 global 或 workspace，且 workspace 要合法' })
        }
        if (action === 'set-index') {
          if (!Array.isArray(body?.paths)) return sendJson(response, 400, { error: 'paths 必须是数组' })
          if (typeof setIndex !== 'function') {
            return sendJson(response, 503, { ok: false, code: 'no-index-set', error: '当前没有可用的记忆索引设置功能', ...getView() })
          }
          const manual = body?.manual === true
          setIndex(target, body.paths, manual)
          const message = body.paths.length
            ? '已保存自选索引'
            : manual ? '已清空这个范围的索引，记忆还在' : '已恢复自动挑选'
          return sendJson(response, 200, { ok: true, message, ...getView() })
        }
        if (action === 'forget-scope') {
          if (target.scope !== 'workspace') {
            return sendJson(response, 400, { error: '只能删除某个工作区的记忆；全局记忆请逐条删' })
          }
          if (typeof forgetScope !== 'function') {
            return sendJson(response, 503, { ok: false, code: 'no-forget-scope', error: '当前没有可用的按工作区删除功能', ...getView() })
          }
          forgetScope(target)
          return sendJson(response, 200, { ok: true, message: `已删除这个工作区的记忆，之后新记的还会出现`, ...getView() })
        }
        const scope = target.scope
        const workspace = target.workspace
        if (typeof organize !== 'function') {
          return sendJson(response, 503, { ok: false, code: 'no-organize', error: '当前没有可用的记忆整理功能', ...getView() })
        }
        const result = await organize({ scope, workspace })
        if (!result?.ok) {
          const code = result?.code ?? 'failed'
          const status = code === 'busy' ? 409 : code === 'invalid' ? 400 : code === 'no-model' ? 503 : 200
          return sendJson(response, status, {
            ok: false,
            code,
            error: result?.message ?? '整理失败',
            message: result?.message ?? '整理失败',
            ...getView(),
          })
        }
        return sendJson(response, 200, { ok: true, message: result.message, result, ...getView() })
      }
      return sendJson(response, 405, { error: '不支持的方法' })
    } catch (error) {
      log?.warn?.(`[personality] 记忆索引请求失败：${error.message}`)
      return sendJson(response, 400, { error: String(error?.message ?? error) })
    }
  }
  ctx.inject(['webServer'], (host) => {
    const server = host?.webServer
    if (!server || typeof server.register !== 'function') {
      log?.warn?.('[personality] webServer 不可用，记忆索引接口没挂上')
      return
    }
    const mount = () => {
      const dispose = server.register({ kind: 'exact', path: MEMORY_INDEX_PATH, handler: handle })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 宿主卸载时路由可能已经没了 */
        }
      }
    }
    if (typeof host.effect === 'function') host.effect(mount, 'personality: memory index api')
    else mount()
  })
  return true
}
