/**
 * git：数据仓库的读写。四条底线（方案 v3 §7）：
 *   1. 绝不交互——GIT_TERMINAL_PROMPT=0 + GIT_ASKPASS=echo + ssh BatchMode；
 *   2. 离线可写——先 local commit，pull/push 失败只记日志、退避重试，不阻塞对话；
 *   3. 冲突不猜——pull --rebase 失败就 abort，保留本地，交给人处理，绝不 force；
 *   4. 强制 LF——.gitattributes + core.autocrlf=false，避免 Windows 上每行都变脏。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const GITATTRIBUTES = [
  '* text=auto eol=lf',
  '*.jsonl text eol=lf',
  '*.md text eol=lf',
  '',
].join('\n')

/**
 * 派生文件不入库：state/ 和根目录的人读 md 都能从 journal 重放出来，
 * 提交它们只会制造无意义的冲突。
 */
export const GITIGNORE = [
  '# 派生缓存，可从 journal 重放',
  'state/',
  'PERSONA.md',
  'USER.md',
  'EXPORT.md',
  'exports/',
  'runtime/',
  'index/vectors.json',
  '*.tmp',
  '',
].join('\n')

/** v1 的默认忽略表。旧仓库升级时只按行替换状态/视图这两类派生项，保留用户自己加的行。 */
const LEGACY_IGNORE_LINES = new Set(['state.json', 'view/'])
const RENAMED_IGNORE_LINES = new Map([['PROFILE.md', 'PERSONA.md']])
const IGNORE_PATTERNS = ['state/', 'PERSONA.md', 'USER.md', 'EXPORT.md', 'exports/', 'runtime/', 'index/vectors.json']

/**
 * 把旧默认 .gitignore 升级成新布局（派生缓存不进 Git）。
 * 只改写认得出的旧模板行；完全自定义的 .gitignore 原样保留。返回是否改动。
 */
export function upgradeGitignore(dataDir) {
  const ignore = join(dataDir, '.gitignore')
  if (!existsSync(ignore)) return false
  const before = readFileSync(ignore, 'utf8')
  if (before.replace(/\r\n/g, '\n') === GITIGNORE) return false
  const lines = before.replace(/\r\n/g, '\n').split('\n')
  const generated = lines.some((line) => line.trim() === '# 派生缓存，可从 journal 重放')
  const hasLegacy = lines.some((line) => LEGACY_IGNORE_LINES.has(line.trim()))
  if (!generated && !hasLegacy) return false
  const out = []
  let changed = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === 'state.json') {
      if (!out.includes('state/')) out.push('state/')
      changed = true
    } else if (trimmed === 'view/') {
      for (const pattern of ['PERSONA.md', 'USER.md', 'EXPORT.md', 'exports/']) {
        if (!out.includes(pattern)) out.push(pattern)
      }
      changed = true
    } else if (RENAMED_IGNORE_LINES.has(trimmed)) {
      const renamed = RENAMED_IGNORE_LINES.get(trimmed)
      if (!out.includes(renamed)) out.push(renamed)
      changed = true
    } else {
      out.push(line)
    }
  }
  // 补齐自动生成模板里还没出现的模式（比如旧文件少了某一行，或改名后的 PERSONA.md）。
  if (generated) {
    for (const pattern of IGNORE_PATTERNS) {
      if (!out.some((line) => line.trim() === pattern)) {
        const tempIndex = out.indexOf('*.tmp')
        if (tempIndex >= 0) out.splice(tempIndex, 0, pattern)
        else out.push(pattern)
        changed = true
      }
    }
  }
  if (changed) {
    writeFileSync(ignore, out.join('\n'), 'utf8')
  }
  return changed
}

const BACKOFF_MS = 10 * 60 * 1000

export function gitEnv(extra = {}) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'echo',
    SSH_ASKPASS: 'echo',
    GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new',
    GIT_AUTHOR_NAME: 'gezhi',
    GIT_AUTHOR_EMAIL: 'gezhi@localhost',
    GIT_COMMITTER_NAME: 'gezhi',
    GIT_COMMITTER_EMAIL: 'gezhi@localhost',
    ...extra,
  }
}

export function git(dataDir, args, opts = {}) {
  try {
    const stdout = execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', ...args], {
      cwd: dataDir,
      env: gitEnv(opts.env),
      encoding: 'utf8',
      timeout: opts.timeout ?? 20000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    return { ok: true, code: 0, stdout: opts.trim === false ? String(stdout ?? '') : String(stdout ?? '').trim(), stderr: '' }
  } catch (error) {
    return {
      ok: false,
      code: typeof error.status === 'number' ? error.status : -1,
      stdout: String(error.stdout ?? '').trim(),
      stderr: String(error.stderr ?? error.message ?? '').trim(),
      missing: error.code === 'ENOENT',
    }
  }
}

export function isRepo(dataDir) {
  return existsSync(join(dataDir, '.git'))
}

/** 最近一次提交的毫秒时间；没有提交或读不到返回 0（用于跨重启延续提交节流窗口）。 */
export function lastCommitTime(dataDir) {
  const res = git(dataDir, ['log', '-1', '--format=%ct'])
  const seconds = Number(res.stdout)
  return res.ok && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0
}

/** 幂等初始化：没有 .git 就建，写 .gitattributes，关掉 autocrlf */
export function ensureRepo(dataDir, { remote } = {}) {
  const created = !isRepo(dataDir)
  // 先探一下 git 本身在不在：没有 .git 时 init 会失败，但已有 .git 却卸载了 git 时
  // 后面的 config/commit 都会逐个失败——启动时就认出来，调用方好一次性跳过。
  const probe = git(dataDir, ['--version'])
  if (probe.missing) return { ok: false, created, code: 'no-git', error: probe.stderr }
  if (created) {
    const init = git(dataDir, ['init', '-b', 'main'])
    if (!init.ok) return { ok: false, created, code: 'init-failed', error: init.stderr || 'git init 失败' }
  }
  const attrs = join(dataDir, '.gitattributes')
  if (!existsSync(attrs)) writeFileSync(attrs, GITATTRIBUTES, 'utf8')
  const ignore = join(dataDir, '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, GITIGNORE, 'utf8')
  upgradeGitignore(dataDir)
  // 旧仓库可能已经跟踪了本机运行计数/向量缓存，取消跟踪但不删磁盘文件
  try {
    git(dataDir, ['rm', '--cached', '-r', '--ignore-unmatch', '--', 'runtime', 'index/vectors.json'])
  } catch {
    // 没有这些文件/还不是仓库都不影响后续
  }
  git(dataDir, ['config', 'core.autocrlf', 'false'])
  git(dataDir, ['config', 'core.safecrlf', 'false'])
  if (remote) {
    const current = git(dataDir, ['remote', 'get-url', 'origin'])
    if (!current.ok) {
      git(dataDir, ['remote', 'add', 'origin', remote])
    } else if (current.stdout !== remote) {
      git(dataDir, ['remote', 'set-url', 'origin', remote])
    }
  }
  return { ok: true, created }
}

export function status(dataDir) {
  const res = git(dataDir, ['status', '--porcelain'])
  if (!res.ok) return { ok: false, dirty: false, lines: [], error: res.stderr }
  const lines = res.stdout.split('\n').filter(Boolean)
  return { ok: true, dirty: lines.length > 0, lines }
}

/**
 * 工作区里改动过的相对路径（含未跟踪文件；重命名的新旧路径都算）。
 * 用 -z 避免文件名里的空格/换行被转义；调用方靠它区分设备专属文件和共享文件。
 */
export function changedPaths(dataDir) {
  // trim:false 保留 porcelain 状态码前面的空格（" M path" 的首列空位很重要）。
  const res = git(dataDir, ['status', '--porcelain', '-z', '--untracked-files=all'], { trim: false })
  if (!res.ok) return { ok: false, paths: [], error: res.stderr }
  const entries = res.stdout.split('\0').filter(Boolean)
  const paths = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const code = entry.slice(0, 2)
    paths.push(entry.slice(3))
    if (code.includes('R') || code.includes('C')) {
      if (entries[i + 1]) paths.push(entries[i + 1])
      i += 1
    }
  }
  return { ok: true, paths }
}

/** 本地提交。没有改动不算失败。 */
export function commitAll(dataDir, message) {
  if (!isRepo(dataDir)) return { ok: false, code: 'no-repo', message: '还不是 git 仓库' }
  // 只提交这个仓库该有的内容，不把用户顺手放进来的其它文件一并 add/commit
  const paths = ['journal', 'config', 'skills', 'README.md', '.gitignore', '.gitattributes']
    .filter((path) => existsSync(join(dataDir, path)))
  if (!paths.length) return { ok: true, code: 'nothing', message: '没有改动' }
  const add = git(dataDir, ['add', '-A', '--', ...paths])
  if (!add.ok) return { ok: false, code: 'add-failed', message: add.stderr }
  const st = status(dataDir)
  if (st.ok && !st.dirty) return { ok: true, code: 'nothing', message: '没有改动' }
  const res = git(dataDir, ['commit', '-m', message, '--no-verify'])
  if (!res.ok) {
    if (/nothing to commit|no changes added/i.test(`${res.stdout}\n${res.stderr}`)) {
      return { ok: true, code: 'nothing', message: '没有改动' }
    }
    return { ok: false, code: 'commit-failed', message: res.stderr || res.stdout }
  }
  return { ok: true, code: 'committed', message: res.stdout.split('\n')[0] ?? '' }
}

export function hasRemote(dataDir) {
  const res = git(dataDir, ['remote'])
  return res.ok && res.stdout.split('\n').includes('origin')
}

/**
 * 远端同步。返回结构化结果，调用方决定怎么记日志——不在这里抛。
 * @returns {{ok:boolean, pulled:boolean, pushed:boolean, conflict?:boolean, message:string}}
 */
export function sync(dataDir, { push = true, timeout = 30000 } = {}) {
  if (!hasRemote(dataDir)) return { ok: true, pulled: false, pushed: false, message: '没有远端，只做本地提交' }

  const pull = git(dataDir, ['pull', '--rebase', '--autostash', 'origin', 'main'], { timeout })
  if (!pull.ok) {
    const rebase = git(dataDir, ['rebase', '--abort'])
    void rebase
    return { ok: false, pulled: false, pushed: false, conflict: true, message: `pull --rebase 失败，已 abort 保留本地：${pull.stderr || pull.stdout}` }
  }

  if (!push) return { ok: true, pulled: true, pushed: false, message: '已拉取，未推送' }
  const pushed = git(dataDir, ['push', 'origin', 'main'], { timeout })
  if (!pushed.ok) {
    return { ok: false, pulled: true, pushed: false, conflict: false, message: `push 失败（本地已提交，稍后重试）：${pushed.stderr || pushed.stdout}` }
  }
  return { ok: true, pulled: true, pushed: true, message: '已同步' }
}

/**
 * 退避器：远端失败后 10 分钟内不再碰网络，避免每轮对话都卡一次超时。
 * 状态只存内存——进程重启重试一次是合理的。
 */
export function createBackoff(windowMs = BACKOFF_MS) {
  let nextAt = 0
  let lastError = ''
  return {
    ready(now = Date.now()) {
      return now >= nextAt
    },
    fail(message, now = Date.now()) {
      nextAt = now + windowMs
      lastError = message
    },
    reset() {
      nextAt = 0
      lastError = ''
    },
    get lastError() {
      return lastError
    },
  }
}
