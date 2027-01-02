import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { dayKey } from '../distill.js'
import { layoutPaths } from '../layout.js'

const defaults = { userReview: 2, growthReview: 1, distill: 1, basis: 1 }
const cooldown = 15 * 60_000
const valid = value => Number.isSafeInteger(value) && value >= 0
const limitOf = (value, fallback) => valid(value) ? value : fallback

function blocked(message) {
  return Object.assign(new Error(message), { code: 'BUDGET_BLOCKED' })
}

// 每天每项只保留聚合值。先按两端用量未知占位，即使进程中断也不退额度、不填假零。
const schema = `CREATE TABLE IF NOT EXISTS usage (
  date TEXT NOT NULL, task TEXT NOT NULL,
  auto INTEGER DEFAULT 0, manual INTEGER DEFAULT 0,
  input INTEGER DEFAULT 0, output INTEGER DEFAULT 0,
  missingInput INTEGER DEFAULT 0, missingOutput INTEGER DEFAULT 0,
  failed INTEGER DEFAULT 0, cooldownUntil INTEGER DEFAULT 0,
  PRIMARY KEY (date, task)
) STRICT;
CREATE TABLE IF NOT EXISTS outcomes (
  date TEXT NOT NULL, task TEXT NOT NULL,
  tracked INTEGER NOT NULL DEFAULT 0, effective INTEGER NOT NULL DEFAULT 0,
  lastEffectiveAt INTEGER, PRIMARY KEY (date, task)
) STRICT`

/** 本机数据目录共享一个账本。事务只跨同步读写，不跨模型调用；配置在每次占额时重读。 */
export function createUsageLedger({ dataDir, cfg = {}, log, now = Date.now, maintenanceDue = () => [] }) {
  const dir = layoutPaths(dataDir).runtimeDir
  const file = join(dir, 'usage.sqlite')

  function access(write, fn) {
    if (write) mkdirSync(dir, { recursive: true })
    else if (!statSync(file, { throwIfNoEntry: false })) return fn(null)
    // 旧宿主可能没有 node:sqlite；只在实际访问时加载，不阻断整个插件。
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: !write, timeout: 250 })
    try {
      if (!write) return fn(db)
      // IMMEDIATE 让多个进程先串行，再校验限额；异常时 close 自动回滚未提交事务。
      db.exec('BEGIN IMMEDIATE')
      db.exec(schema)
      const result = fn(db)
      db.exec('COMMIT')
      return result
    } finally {
      db.close()
    }
  }

  function read(db, time) {
    const date = dayKey(time)
    const enabled = cfg.background?.enabled !== false
    const limit = limitOf(cfg.background?.maxPerDay, 4)
    const tasks = {}
    for (const [task, fallback] of Object.entries(defaults)) {
      tasks[task] = {
        limit: limitOf(cfg[task]?.maxPerDay, fallback), auto: 0, manual: 0,
        input: 0, output: 0, missingInput: 0, missingOutput: 0, failed: 0, cooldownUntil: 0,
      }
    }
    // 冷却从失败时刻起算，不因过午夜而清空。
    const rows = db?.prepare('SELECT * FROM usage WHERE date = ? OR cooldownUntil > ?').all(date, time) ?? []
    for (const { task, date: day, cooldownUntil, ...counts } of rows) {
      if (!Object.hasOwn(tasks, task)) continue
      if (day === date) Object.assign(tasks[task], counts)
      if (cooldownUntil > time) tasks[task].cooldownUntil = Math.max(tasks[task].cooldownUntil, cooldownUntil)
    }
    const remaining = limit - Object.values(tasks).reduce((sum, item) => sum + item.auto, 0)
    // 仅为真的可处理且未冷却的维护任务留最后一额，不预扣次数。
    const reserved = enabled && remaining === 1 && maintenanceDue().some(key => {
      if (key !== 'basis' && key !== 'distill') return false
      if (key === 'basis' && (cfg.basis?.maxReviews === 0 || cfg.basis?.checkMinutes === 0)) return false
      const item = tasks[key]
      return cfg[key]?.enabled !== false && item.auto < item.limit && !item.cooldownUntil
    })
    return { date, enabled, limit, tasks, reserved }
  }

  function week(db, time) {
    const today = new Date(time)
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i, 12))
      return { date, auto: 0, manual: 0, input: 0, output: 0, failed: 0, missingInput: 0, missingOutput: 0 }
    })
    const rows = db?.prepare('SELECT * FROM usage WHERE date BETWEEN ? AND ?').all(days[0].date, days[6].date) ?? []
    for (const row of rows) {
      const day = days.find(item => item.date === row.date)
      if (!day || !Object.hasOwn(defaults, row.task)) continue
      for (const key of Object.keys(day)) if (key !== 'date') day[key] += row[key]
    }
    // 旧版只有用量表，不能把升级前的请求当作无效整理。
    const meteredSince = db?.prepare('SELECT MIN(date) AS first FROM usage WHERE auto + manual > 0').get()?.first ?? null
    const lastEffectiveAt = {}
    for (const day of days) {
      day.tracked = 0
      day.effective = 0
    }
    if (db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='outcomes'").get()) {
      for (const row of db.prepare('SELECT * FROM outcomes WHERE date BETWEEN ? AND ?').all(days[0].date, days[6].date)) {
        const day = days.find(item => item.date === row.date)
        if (!day || !Object.hasOwn(defaults, row.task)) continue
        day.tracked += row.tracked
        day.effective += row.effective
      }
      for (const row of db.prepare('SELECT task, MAX(lastEffectiveAt) AS latest FROM outcomes WHERE date <= ? GROUP BY task').all(days[6].date)) {
        if (Object.hasOwn(defaults, row.task) && valid(row.latest)) lastEffectiveAt[row.task] = new Date(row.latest).toISOString()
      }
    }
    return { trend: days, meteredSince, lastEffectiveAt }
  }

  function snapshot(withTrend = true) {
    try { return access(false, db => {
      const time = now()
      if (db && withTrend) db.exec('BEGIN')
      const current = read(db, time)
      if (withTrend) Object.assign(current, week(db, time))
      return current
    }) } catch (err) {
      log?.warn?.(`[personality] 无法读取用量账本：${err.message}`)
      return null
    }
  }

  function check(task, manual = false, state = snapshot(false)) {
    if (!Object.hasOwn(defaults, task)) throw blocked('未知后台任务')
    if (!state) throw blocked('本机用量账本不可用，已暂停模型请求')
    if (manual) return
    const item = state.tasks[task]
    if (!state.enabled) throw blocked('后台自动模型调用已关闭')
    if (Object.values(state.tasks).reduce((n, t) => n + t.auto, 0) >= state.limit) {
      throw blocked('已达到今日自动请求总上限')
    }
    if (item.auto >= item.limit) throw blocked('已达到该任务今日自动请求上限')
    if (item.cooldownUntil) throw blocked('该任务上次请求失败，仍在冷却中')
    if (state.reserved && (task === 'growthReview' || task === 'userReview')) throw blocked('今日最后一次自动额度预留给待处理的记忆维护')
  }

  function begin(task, manual = false) {
    let date
    let startedAt
    try {
      date = access(true, db => {
        const time = now()
        startedAt = time
        const state = read(db, time)
        check(task, manual, state)
        db.prepare(`INSERT INTO usage (date, task, auto, manual, missingInput, missingOutput)
          VALUES (?, ?, ?, ?, 1, 1) ON CONFLICT(date, task) DO UPDATE SET
          auto = auto + excluded.auto, manual = manual + excluded.manual,
          missingInput = missingInput + 1, missingOutput = missingOutput + 1`)
          .run(state.date, task, manual ? 0 : 1, manual ? 1 : 0)
        return state.date
      })
    } catch (err) {
      if (err.code === 'BUDGET_BLOCKED') throw err
      log?.warn?.(`[personality] 无法登记后台请求：${err.message}`)
      throw blocked('本机用量账本不可用，已暂停模型请求')
    }
    let settled = false
    function finish({ input, output, failed } = {}) {
      if (settled) return
      settled = true
      try {
        access(true, db => {
          const result = db.prepare(`UPDATE usage SET input = input + ?, output = output + ?,
            missingInput = missingInput - ?, missingOutput = missingOutput - ?, failed = failed + ?,
            cooldownUntil = max(cooldownUntil, ?) WHERE date = ? AND task = ?`)
            .run(valid(input) ? input : 0, valid(output) ? output : 0, +valid(input), +valid(output),
              failed ? 1 : 0, failed && !manual ? now() + cooldown : 0, date, task)
          if (!result.changes) throw new Error('原请求占额记录不存在')
          // 只统计已经结束的模型流；同一天旧版及仍在途的流不进入分母。
          db.prepare(`INSERT INTO outcomes(date, task, tracked) VALUES (?, ?, 1)
            ON CONFLICT(date, task) DO UPDATE SET tracked = tracked + 1`).run(date, task)
        })
      } catch (err) {
        log?.warn?.(`[personality] 后台用量结算失败：${err.message}`)
      }
    }
    finish.startedAt = startedAt
    return finish
  }

  // 业务层确认写入成功或给出有效复核结论后，每次请求调用一次。发起时间只用于归属日期，不作为唯一键。
  function markEffective(task, startedAt) {
    if (!Object.hasOwn(defaults, task) || !valid(startedAt)) return false
    try {
      return access(true, db => Boolean(db.prepare(`UPDATE outcomes SET effective = effective + 1,
        lastEffectiveAt = max(coalesce(lastEffectiveAt, 0), ?) WHERE date = ? AND task = ? AND effective < tracked`)
        .run(now(), dayKey(startedAt), task).changes))
    } catch (err) {
      log?.warn?.(`[personality] 记录整理效果失败：${err.message}`)
      return false
    }
  }
  // 主动开口触发主会话：独立按日计数，绝不混入后台请求或 Token。先验限额再抢礼貌锁。
  function claimProactive(limit, claimLock) {
    try {
      return access(true, db => {
        const date = dayKey(now())
        db.exec('CREATE TABLE IF NOT EXISTS proactive (date TEXT PRIMARY KEY, count INTEGER NOT NULL) STRICT')
        const count = db.prepare('SELECT count FROM proactive WHERE date = ?').get(date)?.count ?? 0
        const cap = limitOf(limit, 2)
        if (cap && count >= cap) return { ok: false, dailyLimit: true }
        const lock = claimLock()
        if (!lock.ok) return lock
        db.prepare('INSERT INTO proactive VALUES (?, 1) ON CONFLICT(date) DO UPDATE SET count=count+1').run(date)
        return lock
      })
    } catch (err) {
      log?.warn?.(`[personality] 无法登记主动开口，已跳过：${err.message}`)
      return { ok: false, unavailable: true }
    }
  }
  return { check, begin, snapshot, claimProactive, markEffective }
}
