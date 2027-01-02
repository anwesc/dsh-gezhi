/**
 * 配置：默认值 ← 可移植设置（仓库里的 config.json） ← 本机锚点 ← 行内 config。
 *
 * 分两层是为了整仓迁移：
 * - <dataDir>/config/config.json：跟着仓库/设备走的可移植设置（只存改过的键，不写默认值）；
 * - $DSH_HOME/personality.json（或 DSH_PERSONALITY_CONFIG）：只留本机路径、设备 id、
 *   远端地址与密钥，这些不该跟着仓库泄出去。
 *
 * 旧版本把全部设置写在 personality.json 里：读取时仍把它们当「低优先级可移植设置」兼容，
 * 启动时 migratePortableConfig() 会把它们搬进仓库、并把本机文件剥到只剩本机键。
 * 环境变量 DSH_PERSONALITY_DIR 可直接改数据目录（测试用）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { expandPath } from './paths.js'
import { legacyRepoConfigPath, repoConfigPath } from './layout.js'
import { BOND } from './bond.js'
import { USER_REVIEW } from './userReview.js'
import { GROWTH_REVIEW } from './growth.js'

/** 旧版默认存储仓库：默认目录改名后只用于一次性迁移与迁移失败时的回退 */
export const LEGACY_DEFAULT_DATA_DIR = join(homedir(), '.personality')

export const DEFAULT_CONFIG = {
  enabled: true,
  /** 数据目录（git 仓库）：跨端同步的就是它 */
  dataDir: join(homedir(), '.gezhi'),
  /** DSH home；留空自动取 $DSH_HOME 或 ~/.dsh */
  dshHome: '',
  /** 设备 id；留空自动生成并写入 $DSH_HOME/personality/device.json */
  deviceId: '',
  /** 人格自己的名字。配置文件是唯一来源；seed / 改名时同步写进 config/config.json */
  name: '',
  /** 对用户的称呼。配置文件是唯一来源；seed / 改名时同步写进 config/config.json */
  userName: '老大',
  /** 设置页的配色模板（只影响设置页 UI，不影响注入文本） */
  ui: { theme: 'default' },
  journal: {
    git: true,
    push: false,
    remote: '',
    /** 全量记每条对话（进 journal 供索引，不进 state.json）；关掉只留情绪/记忆事件 */
    recordMessages: true,
    pullTimeoutMs: 20_000,
    commitDebounceMs: 5_000,
    /** 两条自动提交之间的最短间隔（分钟）；0 = 不限 */
    commitIntervalMinutes: 30,
    pushDebounceMs: 60_000,
  },
  mood: {
    debounceMs: 2_000,
    halfLifeHours: 6,
  },
  bond: {
    /** 关系够轮次和天数就自动升一级；手动 persona_bond 仍可用 */
    autoGrow: true,
    minTurnsPerLevel: BOND.minTurnsPerLevel,
    minDaysPerLevel: BOND.minDaysPerLevel,
  },
  prompt: {
    order: 130,
    maxChars: 1_600,
    /** 用户自己补的要求：接在人格块最后，单独预算（500 字），不参与 maxChars 裁剪 */
    custom: '',
    /** 关于老大的观察：单独一块注入，单独预算 */
    userOrder: 131,
    userMaxChars: 400,
  },
  /** 仅限制自动后台模型请求；手动整理单独统计。每日上限设为 0 禁止自动调用。 */
  background: { enabled: true, maxPerDay: 4 },
  /** 用户模型的后台整理：每 N 轮或空闲 M 分钟后，从最近对话里抽 0-3 条有原话的观察 */
  userReview: {
    enabled: true,
    everyTurns: USER_REVIEW.everyTurns,
    idleMinutes: USER_REVIEW.idleMinutes,
    maxPerDay: USER_REVIEW.maxPerDay,
    pruneEnabled: USER_REVIEW.pruneEnabled,
    pruneStaleDays: USER_REVIEW.pruneStaleDays,
  },
  /** 性格的日常慢成长：后台从最近对话里找长期证据，小步推动哪根轴；护栏见 traits.js */
  growthReview: {
    enabled: GROWTH_REVIEW.enabled,
    everyTurns: GROWTH_REVIEW.everyTurns,
    idleMinutes: GROWTH_REVIEW.idleMinutes,
    maxPerDay: GROWTH_REVIEW.maxPerDay,
  },
  memory: {
    /** 强度减半天数 */
    halfLifeDays: 21,
    /** 索引预算：工作区块（当前项目）与全局块各有一份总字数；能装几条由字数决定 */
    indexMaxChars: 900,
    globalMaxChars: 600,
    /** 强度 ≥ 此值常驻索引；低于 hideBelow 只能显式召回 */
    strongThreshold: 0.5,
    hideBelow: 0.2,
    /** 折叠建议：多久没召回、强度低到多少、同 tag 至少几条 */
    foldAfterDays: 30,
    foldBelowStrength: 0.4,
    foldMinGroup: 3,
    /** 每多少轮提一次整理建议、一次会话最多提几次 */
    foldEveryTurns: 30,
    /** 未闭环提醒：每多少轮最多提一次；0 表示不提 */
    loopEveryTurns: 20,
    /** 注入命中后多久内不重复记 recall */
    weakRecallHours: 6,
    /** 写记忆的轻提醒：同一类信号一次会话只提一次，提完冷却，最近写过就不提 */
    nudgeEnabled: true,
    nudgeCooldownMinutes: 30,
    nudgeRecentWriteHours: 24,
    /** 0 表示不按次数掐 */
    nudgeMaxPerSession: 0,
    /** 用户说出偏好/习惯/约定/边界时，自动记一条低置信度观察（不打扰对话） */
    autoObservation: true,
    /** 索引满、有页排不进来时，自动把同标签的冷记忆合成 digest（不调模型） */
    autoDefrag: true,
    autoLinkNeighbors: 3,
    /** 写入门控：只记长期成立的事，一次性/猜测/模糊评价直接拦下（工具可 force 覆盖） */
    gateEnabled: true,
    gateMinConfidence: 0.7,
    /** 从全量对话里按字面召回相关片段（二元组倒排，不做向量） */
    recallEnabled: true,
    recallMaxLines: 2,
    /** 可选向量检索：OpenAI 兼容的 /embeddings；默认关，开了对话原文会发给这个服务 */
    embedding: {
      enabled: false,
      baseUrl: '',
      model: '',
      dims: 0,
      timeoutMs: 8000,
    },
  },
  /** 主动开口：对话安静下来后，自己想起一件事说一句。宁缺毋滥。 */
  proactive: {
    enabled: true,
    /** 两次主动开口之间的随机间隔（分钟） */
    minMinutes: 60,
    maxMinutes: 120,
    /** 最后一条对话结束后，至少安静多少分钟才允许主动开口；0 = 不额外等待 */
    quietMinutes: 10,
    /** 本机跨会话每日上限，0 不限；独立于后台调用预算。 */
    maxPerDay: 2,
    /** 一次会话最多开口几次；0 = 不限制单个会话 */
    maxPerSession: 0,
    /** 只在当地时间的这些时段里主动开口；空 = 全天，格式 HH:MM-HH:MM，可多段、可跨午夜 */
    timeWindow: '09:00-23:00',
    /** 跨插件的共享冷却（秒）：别的插件刚说过话就让一让 */
    cooldownSeconds: 180,
    pollIntervalMs: 30_000,
    /** 低于这个强度的记忆不主动提 */
    minStrength: 0.35,
    /** 提过之后隔多少天再提同一条 */
    rementionDays: 7,
    /** 会话级开关的记忆时长（天）：过期自动清掉，0 表示永不过期 */
    sessionTtlDays: 7,
  },
  /** 工作记录：一轮里真正动过手（改文件、跑命令）才落一条，不推断语义 */
  worklog: {
    enabled: true,
    /** 至少几步才记；少于这个数当作查询/闲聊，不占记忆 */
    minActions: 2,
    /** 「工作记录」类整理页超过这么多天自动归档（软删）；0 表示不按时间归档 */
    digestRetainDays: 60,
  },
  /** 自动巩固：空闲时把放冷了的旧记忆压成一条摘要（调宿主默认模型，一天最多几次） */
  distill: {
    enabled: true,
    /** 回合结束后多久没动静才动手（分钟） */
    idleMinutes: 30,
    /** 少于这么多条就不值得跑一次模型 */
    minCandidates: 3,
    /** 一次最多压几条 */
    maxPerRun: 10,
    /** 一天最多几次 */
    maxPerDay: 1,
    /** 至少放了这么多天 */
    minAgeDays: 7,
    /** 强度低于这个才算「冷」 */
    maxStrength: 0.5,
  },
  /** 记忆的依据：挂代码位置的那几条，定时核对还成不成立 */
  basis: {
    enabled: true,
    /** 多久巡一次（分钟） */
    checkMinutes: 120,
    /** 一次最多让模型复核几条（花钱的地方） */
    maxReviews: 1,
    /** 每日自动模型复核上限；不限制本地文件检查 */
    maxPerDay: 1,
  },
  /** 情节层：把连续对话切成「一段事」，只存摘要（全文仍留在 message 事件里） */
  episode: {
    enabled: true,
    /** 相邻两条消息隔这么久，就当换了一段（分钟） */
    gapMinutes: 20,
  },
  /** 首次引导的默认值；正式使用应通过 persona_seed 写入 seed 事件 */
  seed: { name: '', gender: '', userCall: '' },
  /** 打开后把主要动作写进日志（排查用） */
  debug: false,
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * 绝不进仓库的本机键：路径、设备身份、可能带凭据的远端与密钥。
 * 其余白名单设置都可移植；新增键默认归可移植，除非显式列在这里。
 */
export const LOCAL_ONLY_PATHS = Object.freeze([
  'dataDir',
  'dshHome',
  'deviceId',
  'journal.remote',
  'memory.embedding.apiKey',
])
const LOCAL_ONLY = new Set(LOCAL_ONLY_PATHS)

export function isLocalOnlyPath(path) {
  return LOCAL_ONLY.has(path)
}

function flattenLeaves(value, prefix, entries) {
  if (!isPlain(value)) {
    if (prefix) entries.push([prefix, value])
    return
  }
  const keys = Object.keys(value)
  if (!keys.length) {
    if (prefix) entries.push([prefix, {}])
    return
  }
  for (const key of keys) {
    const path = prefix ? `${prefix}.${key}` : key
    const child = value[key]
    if (isPlain(child) && Object.keys(child).length) flattenLeaves(child, path, entries)
    else entries.push([path, child])
  }
}

function writeNested(out, path, value) {
  const parts = path.split('.')
  let cursor = out
  for (const part of parts.slice(0, -1)) {
    if (!isPlain(cursor[part])) cursor[part] = {}
    cursor = cursor[part]
  }
  cursor[parts[parts.length - 1]] = value
}

/**
 * 把一个配置对象按「可移植 / 仅本机」拆开。数组与标量整体归到所在路径。
 * @returns {{ portable: object, local: object }}
 */
export function splitConfig(config = {}) {
  const portable = {}
  const local = {}
  const entries = []
  if (isPlain(config)) flattenLeaves(config, '', entries)
  for (const [path, value] of entries) {
    writeNested(isLocalOnlyPath(path) ? local : portable, path, value)
  }
  return { portable, local }
}

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain)
  if (isPlain(value)) {
    const out = {}
    for (const [key, child] of Object.entries(value)) out[key] = clonePlain(child)
    return out
  }
  return value
}

/** 只补目标缺失的叶子，不覆盖已有值（仓库已有设置优先于旧本机遗留）。 */
function fillMissing(target, source) {
  let changed = false
  for (const [key, value] of Object.entries(source ?? {})) {
    if (target[key] === undefined) {
      target[key] = clonePlain(value)
      changed = true
    } else if (isPlain(target[key]) && isPlain(value)) {
      changed = fillMissing(target[key], value) || changed
    }
  }
  return changed
}

function readJsonObject(file, { warn = true } = {}) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (isPlain(parsed)) return parsed
    if (warn) console.warn(`[personality] 读取 ${file} 失败，忽略：不是 JSON 对象`)
  } catch (error) {
    if (error?.code !== 'ENOENT' && warn) {
      // 配置坏了不应该让插件起不来：退回默认值，并在启动日志里留一条。
      console.warn(`[personality] 读取 ${file} 失败：${error.message}`)
    }
  }
  return {}
}

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.persona.${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
}

/** 深合并 plain object；数组和标量直接覆盖 */
export function mergeConfig(base, patch) {
  const out = { ...base }
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) continue
    out[key] = isPlain(value) && isPlain(base[key]) ? mergeConfig(base[key], value) : value
  }
  return out
}

export function resolveDshHome(config = {}, env = process.env) {
  const fromConfig = expandPath(config.dshHome, { env })
  if (fromConfig) return resolve(fromConfig)
  if (env.DSH_HOME) return resolve(env.DSH_HOME)
  return join(homedir(), '.dsh')
}

/**
 * 存储仓库路径：空白回退默认目录；支持 `~`、`$VAR`、`${VAR}`、`%VAR%`。
 * 配置读取和设置页保存校验共用这一处，避免两边的展开规则漂移。
 */
export function resolveDataDir(value, env = process.env) {
  const expanded = expandPath(value, { env }) || expandPath(DEFAULT_CONFIG.dataDir, { env })
  return resolve(expanded)
}

/** 配置文件位置：DSH_PERSONALITY_CONFIG 优先，否则 $DSH_HOME/personality.json。设置页要用同一个路径。 */
export function configFilePath(config = {}, env = process.env) {
  const explicit = env.DSH_PERSONALITY_CONFIG
  if (explicit) return resolve(explicit)
  return join(resolveDshHome(config, env), 'personality.json')
}

export function loadConfig(inline = {}, env = process.env) {
  const dshHome = resolveDshHome(inline, env)
  const localFile = configFilePath(inline, env)
  const fromLocal = readJsonObject(localFile)
  // 先确定数据目录，才能去读仓库里的 config/config.json。
  const provisional = mergeConfig(mergeConfig(DEFAULT_CONFIG, fromLocal), inline)
  if (env.DSH_PERSONALITY_DIR) provisional.dataDir = env.DSH_PERSONALITY_DIR
  const dataDir = resolveDataDir(provisional.dataDir, env)
  const repoFile = repoConfigPath(dataDir)
  // 启动迁移发生在 loadConfig 之后：旧仓库还只有根目录 config.json 时也能读到。
  const fromRepo = readJsonObject(existsSync(repoFile) ? repoFile : legacyRepoConfigPath(dataDir))

  const localParts = splitConfig(fromLocal)
  const repoParts = splitConfig(fromRepo)
  // 默认值 ← 旧本机配置里的可移植键（兼容旧版） ← 仓库 config.json ← 仅本机键 ← 行内 config。
  let merged = mergeConfig(DEFAULT_CONFIG, localParts.portable)
  merged = mergeConfig(merged, repoParts.portable)
  merged = mergeConfig(merged, localParts.local)
  merged = mergeConfig(merged, inline)
  merged.dshHome = dshHome
  if (env.DSH_PERSONALITY_DIR) merged.dataDir = env.DSH_PERSONALITY_DIR
  merged.dataDir = resolveDataDir(merged.dataDir, env)
  /** 可移植设置文件（仓库内）；设置页把可移植键写到这里 */
  merged.configFile = repoFile
  /** 本机锚点文件：路径、设备 id、remote、密钥 */
  merged.localConfigFile = localFile
  return merged
}

/**
 * 默认目录改名时的一次性迁移：把旧默认存储仓库整体改名为新默认仓库。
 * 只有在当前生效的 dataDir 正好是新默认目录、旧默认目录存在且新目录不存在时才动手；
 * 显式指向旧路径、自定义路径（含环境变量覆盖）都不动。目标已存在时跳过，不覆盖也不合并。
 * 必须在 loadConfig 读取仓库配置之前执行，迁移成功后重新 loadConfig 才能读到随仓库搬来的设置。
 * 返回迁移后的目录；没有迁移返回 null。失败时原样抛出（由启动流程告警，旧目录不动）。
 */
export function migrateDefaultDataDir(cfg, { legacyDir = LEGACY_DEFAULT_DATA_DIR, nextDir = DEFAULT_CONFIG.dataDir, rename = renameSync } = {}) {
  if (!cfg?.dataDir) return null
  const legacy = resolve(legacyDir)
  const next = resolve(nextDir)
  if (legacy === next || resolve(cfg.dataDir) !== next) return null
  if (!existsSync(legacy) || existsSync(next)) return null
  rename(legacy, next)
  return next
}

/**
 * 启动时加载配置：先按现在的默认目录读配置，需要时迁移旧默认仓库，迁完重读仓库设置。
 * 如果改名失败（例如旧目录正被占用），回退到旧默认仓库继续读配置，绝不切到空的新目录。
 * 返回 { cfg, migrated, error }；migrated 是迁移后的目录或 null，error 是迁移失败原因或 null。
 */
export function loadStartupConfig(inline = {}, env = process.env, options = {}) {
  let cfg = loadConfig(inline, env)
  try {
    const migrated = migrateDefaultDataDir(cfg, options)
    if (migrated) cfg = loadConfig(inline, env)
    return { cfg, migrated, error: null }
  } catch (error) {
    const legacy = resolve(options.legacyDir ?? LEGACY_DEFAULT_DATA_DIR)
    return { cfg: loadConfig({ ...inline, dataDir: legacy }, env), migrated: null, error }
  }
}

/**
 * 启动时的一次性迁移：把旧 personality.json 里的可移植键搬进 <dataDir>/config/config.json，
 * 本机文件只留 LOCAL_ONLY_PATHS。已有仓库设置优先（只补仓库缺的键），不覆盖别的设备写过的值。
 * 同时保证仓库里有一个 config.json（没有可移植设置时就是 `{}`），让仓库自描述。
 * 解析失败时什么都不写，宁可暂时保留旧文件，也不丢用户的设置。
 */
export function migratePortableConfig(cfg) {
  const localFile = cfg?.localConfigFile ?? configFilePath(cfg ?? {})
  const dataDir = cfg?.dataDir
  if (!dataDir) return { ok: false, error: '没有数据目录，跳过配置迁移' }
  const repoFile = repoConfigPath(dataDir)

  let localRaw = {}
  if (existsSync(localFile)) {
    const parsed = readJsonObject(localFile)
    if (Object.keys(parsed).length === 0) {
      // 可能是空对象文件，也可能是坏 JSON；只有确认能解析才继续（空对象本身无迁移意义）。
      try {
        JSON.parse(readFileSync(localFile, 'utf8'))
      } catch (error) {
        return { ok: false, error: `本机配置 ${localFile} 读取失败：${error.message}` }
      }
    }
    localRaw = parsed
  }
  const localParts = splitConfig(localRaw)
  const legacyPortable = localParts.portable
  const hasLegacy = Object.keys(legacyPortable).length > 0

  let repoExists = existsSync(repoFile)
  let repoRaw = {}
  if (repoExists) {
    try {
      const parsed = JSON.parse(readFileSync(repoFile, 'utf8'))
      if (!isPlain(parsed)) throw new Error('不是 JSON 对象')
      repoRaw = parsed
    } catch (error) {
      return { ok: false, error: `仓库配置 ${repoFile} 读取失败：${error.message}` }
    }
  }
  const repoParts = splitConfig(repoRaw)
  let repo = repoParts.portable
  let changed = Object.keys(repoParts.local).length > 0
  if (!repoExists) changed = true
  if (hasLegacy) changed = fillMissing(repo, legacyPortable) || changed

  if (changed) {
    try {
      writeJsonAtomic(repoFile, repo)
      repoExists = true
    } catch (error) {
      return { ok: false, error: `写入仓库配置 ${repoFile} 失败：${error.message}` }
    }
  }
  let stripped = false
  if (hasLegacy) {
    try {
      writeJsonAtomic(localFile, localParts.local)
      stripped = true
    } catch (error) {
      return { ok: false, error: `更新本机配置 ${localFile} 失败：${error.message}` }
    }
  }
  return { ok: true, imported: hasLegacy, changed, stripped, repoFile, localFile }
}
