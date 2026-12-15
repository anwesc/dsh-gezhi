/**
 * 宿主适配：logger 取法、项目 id、会话 cwd、按会话 id 找 agent。
 * 都是无状态的小工具，跟宿主（cordis / DSH）的形状打交道。
 */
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
