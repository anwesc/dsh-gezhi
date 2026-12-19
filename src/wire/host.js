/**
 * 宿主适配：logger 取法、项目 id、会话 cwd、按会话 id 找 agent。
 * 都是无状态的小工具，跟宿主（cordis / DSH）的形状打交道。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'

/** cordis 的 ctx.logger 是函数（`ctx.logger('name')` 返回 logger），测试里也可能直接给对象。两种都接。 */
export function pickLogger(ctx) {
  let candidate = ctx?.logger ?? console
  if (typeof candidate === 'function') {
    try {
      candidate = candidate('persona') ?? console
    } catch {
      candidate = console
    }
  }
  const emit = (level) => (message) => {
    const fn = candidate?.[level]
    if (typeof fn === 'function') return fn.call(candidate, message)
    return console[level === 'debug' || level === 'info' ? 'log' : level]?.(message)
  }
  return { info: emit('info'), warn: emit('warn'), debug: emit('debug') }
}

export function projectId(cwd) {
  if (!cwd) return undefined
  const windows = /^[a-z]:|^\\\\/i.test(cwd)
  const path = windows ? win32.normalize(cwd).toLowerCase().replace(/\\+$/, '') : posix.normalize(cwd).replace(/\/+$/, '') || '/'
  return createHash('sha256').update(path).digest('hex').slice(0, 24)
}

/** 旧版 projectId（纯路径哈希），只用来匹配升级前写进 journal 的 message/episode */
export const legacyProjectId = projectId

function hash24(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

/**
 * 把 git 远端地址归一成 `host[:port]/path`：
 *   去凭据、去尾部 `.git`/斜杠、协议和 ssh 的 scp 写法统一、host 小写。
 * 同一仓库不管用 https 还是 ssh、有没有凭据，都得到同一个串；认不出返回 undefined。
 */
export function normalizeRemote(url) {
  let value = String(url ?? '').trim()
  if (!value) return undefined
  let host = ''
  let pathPart = ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      const parsed = new URL(value)
      host = parsed.hostname.toLowerCase()
      const defaultPort = parsed.protocol === 'https:' ? '443' : parsed.protocol === 'http:' ? '80' : parsed.protocol === 'ssh:' ? '22' : ''
      if (parsed.port && parsed.port !== defaultPort) host += `:${parsed.port}`
      pathPart = parsed.pathname
      if (parsed.protocol === 'file:') return fileRemotePath(parsed.pathname)
    } catch {
      return undefined
    }
  } else if (!/^[a-z]:[\\/]/i.test(value) && !value.startsWith('/') && !value.startsWith('.') && !value.startsWith('\\\\')) {
    // scp 写法：[user@]host:path
    const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(value)
    if (!scp) return undefined
    host = scp[1].toLowerCase()
    pathPart = scp[2]
  } else {
    return undefined
  }
  const clean = pathPart
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
  if (!host || !clean) return undefined
  return `${host}/${clean}`
}

function fileRemotePath(pathname) {
  let value = decodeURIComponent(pathname)
  if (/^\/[a-z]:/i.test(value)) value = value.slice(1)
  const windows = /^[a-z]:/i.test(value)
  const normalized = windows ? win32.normalize(value).toLowerCase().replace(/\\+$/, '') : posix.normalize(value).replace(/\/+$/, '')
  return `file:${normalized}`
}

function originOf(cwd) {
  try {
    const out = execFileSync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 800,
      windowsHide: true,
    })
    return out.trim()
  } catch {
    return ''
  }
}

/** 无远端时的回退：设备 id + 规范化真实路径；两台电脑同路径的两个本地仓库不会合体 */
function localWorkspaceId(cwd, deviceId) {
  if (!cwd) return undefined
  const windows = /^[a-z]:|^\\\\/i.test(cwd)
  const path = windows ? win32.normalize(cwd).toLowerCase().replace(/\\+$/, '') : posix.normalize(cwd).replace(/\/+$/, '') || '/'
  return hash24(`${deviceId ?? ''}\n${path}`)
}

/**
 * 工作区 id 工厂（带缓存）：git 远端归一化哈希优先 → 同一仓库跨机器/路径同 id；
 * 没有远端（非 git 仓库、无 origin）→ 设备 id + 路径回退。
 * @param {string} [deviceId]
 * @param {{ origin?: (cwd: string) => string, ttlMs?: number }} [options]
 */
export function createProjectId(deviceId, options = {}) {
  const origin = options.origin ?? originOf
  const ttlMs = Math.max(0, options.ttlMs ?? 5 * 60 * 1000)
  const cache = new Map()
  const compute = (cwd) => {
    if (!cwd) return undefined
    const remote = normalizeRemote(origin(cwd))
    return remote ? hash24(remote) : localWorkspaceId(cwd, deviceId)
  }
  const idOf = (cwd) => {
    if (!cwd) return undefined
    const now = Date.now()
    const hit = cache.get(cwd)
    if (hit && ttlMs > 0 && now - hit.at < ttlMs) return hit.id
    const id = compute(cwd)
    cache.set(cwd, { id, at: now })
    return id
  }
  idOf.clear = () => cache.clear()
  return idOf
}

export const sessionCwd = (agent) => agent?.session?.header?.cwd ?? agent?.session?.cwd ?? agent?.cwd

/**
 * 按会话 id 找 agent：优先查注册表，找不到再扫 roots（有的宿主用
 * session.header.id 而不是 agent.id）。没传 id 就用 activeId() 给的那个。
 * @param {any} agents ctx.agents
 * @param {string | undefined} sessionId
 * @param {() => string | undefined} [activeId]
 */
export function findAgentIn(agents, sessionId, activeId) {
  if (!agents) return undefined
  const id = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : activeId?.()
  if (!id) return undefined
  const direct = typeof agents.get === 'function' ? agents.get(id) : undefined
  if (direct !== undefined) return direct
  const roots = typeof agents.roots === 'function' ? agents.roots() : []
  return roots.find((agent) => agent.id === id || agent.session?.header?.id === id || agent.session?.id === id)
}
