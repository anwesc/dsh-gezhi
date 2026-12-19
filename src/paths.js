/**
 * 路径展开：用户可以把存储仓库写到 `~/.personality`、`%USERPROFILE%\persona`、
 * `$HOME/persona` 或 `${DSH_HOME}/persona`。参考 dsh-plugin-memory 的 expandPath：
 * 跨平台、未知变量原样保留（不静默变成一个空路径或当前目录）。
 */
import { homedir } from 'node:os'

/** 只认开头的 `~`，后面必须是结尾或分隔符，避免把 `~foo` 当成用户目录。 */
const TILDE = /^~(?=$|[\\/])/
/** `%VAR%`（Windows 写法）、`${VAR}` 与 `$VAR`；一次替换，不递归展开变量值。 */
const VARIABLE = /%([^%\\/]+)%|\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g

/** Windows 的环境变量名不区分大小写；显式传入的 env 也按同一规则查找。 */
function lookupEnv(env, name) {
  if (!env || typeof env !== 'object') return undefined
  if (Object.prototype.hasOwnProperty.call(env, name)) return env[name]
  const lower = name.toLowerCase()
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key]
  }
  return undefined
}

/**
 * @param {unknown} value 配置里的原始路径
 * @param {{ home?: string, env?: Record<string, string | undefined> }} [options]
 * @returns {string} 展开后的路径；空值或非字符串返回 ''
 */
export function expandPath(value, { home = homedir(), env = process.env } = {}) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text) return ''
  const withHome = TILDE.test(text) ? `${home}${text.slice(1)}` : text
  return withHome.replace(VARIABLE, (whole, windows, braced, bare) => {
    const found = lookupEnv(env, windows ?? braced ?? bare)
    return found === undefined ? whole : found
  })
}
