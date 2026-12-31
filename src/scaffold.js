/**
 * 仓库脚手架：第一次用某个数据目录时，放一份自述说明，并建好个人技能目录。
 *
 * 学自 dsh-plugin-memory 的 ensureMemoryScaffold：只补缺失的文件，永不覆盖用户的文件。
 * 数据目录现在可以由用户在设置页指定，仓库里得有一份能自己解释分层的说明。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SKILLS_DIR_NAME } from './skills.js'

export const STORAGE_README_NAME = 'README.md'

export function storageReadme() {
  return [
    '# 格·记忆仓库',
    '',
    '这是 dsh-gezhi 的存储仓库：一个可以整个拷走、备份或交给 Git 同步的目录。',
    '这份说明由插件在你第一次使用这个目录时生成，只在文件不存在时补上；之后它归你，插件不会覆盖。',
    '',
    '## 目录一览',
    '',
    '根目录只放给人看的 Markdown；数据各自进对应的文件夹：',
    '',
    '```text',
    '格·记忆仓库/',
    '├─ README.md                这份说明',
    '├─ PERSONA.md               格·记忆档案（人读投影；旧名 PROFILE.md）',
    '├─ USER.md                  关于你（人读投影）',
    '├─ EXPORT.md                上次 persona_export 的 Markdown 导出（导出后才有）',
    '├─ journal/                 唯一真源：<设备>/<YYYY-MM>.jsonl',
    '├─ skills/                  个人技能说明书',
    '├─ config/config.json       可移植设置（跟着仓库走）',
    '├─ state/state.json         重放缓存（可删，会重建）',
    '├─ runtime/                 运行计数：distill.json、user-review.json',
    '├─ index/vectors.json       向量检索缓存',
    '└─ exports/                 整包导出 zip',
    '```',
    '',
    '## 分层：谁是真正的数据',
    '',
    '| 层 | 路径 | 说明 | 进 Git |',
    '| --- | --- | --- | --- |',
    '| 真源 | `journal/<设备>/<YYYY-MM>.jsonl` | 只追加的事件流。记忆、关系、工作记录都在这里；每台设备只写自己的目录。 | 是 |',
    '| 可移植设置 | `config/config.json` | 跟着人和仓库走的设置；只存改过的键。 | 是 |',
    '| 重放缓存 | `state/state.json` | 从 journal 重放出来的快照，启动时自动校验，删了会重建。 | 否 |',
    '| 人读投影 | `PERSONA.md`、`USER.md` | 放在根目录，给人看的格·记忆档案和用户模型；重放时重写，不要手改。 | 否 |',
    '| 导出文件 | `EXPORT.md`、`exports/*.zip` | persona_export 生成的 Markdown 和整包；导出后才有。 | 否 |',
    '| 向量旁路 | `index/vectors.json` | 开启向量检索后的 embedding 缓存；删了会自动重建（会重新请求服务）。 | 是 |',
    '| 运行计数 | `runtime/distill.json`、`runtime/user-review.json` | 自动巩固的当日次数、依据核对的时间、用户模型自动整理的次数与游标，内部使用。 | 是 |',
    '| 个人技能 | `skills/` | 给模型按需加载的说明书（技能）；不写 journal、不参与重放，靠 DSH 原生 skill 工具读取。 | 是 |',
    '| 仓库自带 | README.md、.gitattributes、.gitignore | 说明与 Git 配置；缺失时自动生成，不覆盖已有文件。 | 是 |',
    '',
    '**唯一真源是 journal。** 备份、同步、迁移都带上整个目录；只要 journal 在，`state/state.json`、`PERSONA.md` 和 `USER.md` 都能从事件流重放出来。',
    '每台设备只追加自己名下的 journal 文件，所以多端用 git pull --rebase 同步时不会争同一批行。',
    '',
    '## 个人技能（skills/）',
    '',
    '这里放「说明书」，不是记忆：每个技能一个目录 `<名字>/SKILL.md`（可以带自己的参考文件），或者一个扁平的 `<名字>.md`。',
    '',
    '- 技能以 frontmatter 里的 `name` 为准，只能是小写字母、数字、连字符（kebab-case）；`description` 必填，写清「什么时候用」。',
    '- 技能会由 DSH 原生的 skill 工具按需加载，不写 journal，也不参与重放；整仓迁移时连 `skills/` 一起走。',
    '- 可选：`whenToUse`；`disable-model-invocation: true` 让模型不自动调用；`user-invocable: false` 只看不让手动 `/技能名` 调。',
    '- 改完不用重启；平台不支持监听目录时会退化成每次查询重新扫描。中文说明见 `skills/README.md`。',
    '',
    '## 维护协议：怎么记、怎么忆、怎么忘',
    '',
    '学自 dsh-plugin-memory 的 MEMORY.md：仓库不只存数据，自己也说明怎么维护。',
    '',
    '- **记**：只记值得长期留下的——用户明确要求记的，或整理过的。用 `persona_remember`：`subject: "self"` 是我的记忆，`subject: "user"` 是对用户的观察（要有原话证据）。同一 `path` 再记就是更新；每次写入都追加进 journal，旧值可追溯。',
    '- **忆**：每轮注入默认只带热页索引；正文用 `persona_recall` 按关键词或 `path` 翻。写页时用 `links` 连上 1–3 条相关页，命中时邻居会跟着浮出来。',
    '- **整理 / 忘**：冷页会进折叠候选，压不压、怎么压由对话里的 `persona_digest` 决定；被折叠的旧页标 `supersededBy`，仍可展开。只有用户明确要求时才 `persona_forget`。',
    '- **格·记忆与关系**：不靠手改文件。`persona_grow`、`persona_shift`、`persona_observe`、关系事件都写进 journal，再由重放投影到根目录的 `PERSONA.md`、`USER.md`。',
    '- **谁归谁**：这份 README.md 归你，插件只在它不存在时补一份；其余文件不要在 DSH 运行时手改。',
    '- **一句话**：仓库 = 只追加的事件流 + 可重建的投影 + 这份协议。接手的人先读这里，不要直接改 `state/state.json`。',
    '',
    '## 配置怎么分：config/config.json',
    '',
    '- 仓库里的 `config/config.json` 放**可以跟着人走**的设置：默认就是全部白名单设置里，去掉下面 5 个本机键之后剩下的（心情、注入长度、记忆 / 情节 / 巩固 / 依据核对等行为参数，含 `journal.git`、`journal.push`）。它跟着仓库一起备份、迁移。',
    '- 本机的 `$DSH_HOME/personality.json` 只保留 5 个**跟这台机器绑定或私密**的键：`dataDir`、`dshHome`、`deviceId`、`journal.remote`、`memory.embedding.apiKey`。换机器要重新填；`memory.embedding.baseUrl` / `model` 属于可移植设置，会随仓库走（别把凭据写进 baseUrl）。',
    '- 仓库里的 `config/config.json` 不会带 `dataDir`、`dshHome`、设备 id、远端地址、embedding 密钥；`persona_export` 的 zip 也只带「可移植的那部分」设置。',
    '- 升级兼容：旧版把所有设置都写在本机文件里，照样能读；旧布局根目录的 `config.json` 启动时会自动搬到 `config/config.json`。环境变量 `DSH_PERSONALITY_DIR` / `DSH_PERSONALITY_CONFIG` 仍然最优先。',
    '- 改设置用 DSH 主界面左侧「插件」正下方的「格·记忆」，或直接改 `config/config.json`，重启 / 重载 DSH 后生效；不要同时让两台设备改同一个键后盲目合并冲突。',
    '',
    '## 多设备怎么汇总',
    '',
    '- 每台设备只写自己的 `journal/<deviceId>/<YYYY-MM>.jsonl`；但它不是只读自己的：启动加载和每次刷新都会**扫描全部设备目录**，同一个事件 `id` 只算一次，按 `(at, id)` 全局排序后重放进**同一份** state。',
    '- 于是格·记忆、心情、关系、记忆页、观察、召回 / 折叠 / 遗忘、情节摘要、里程碑都在同一份重放结果里；两台设备各记一半也不会变成两份割裂的人格。',
    '- 对话原文只进 `journal/`（`message` 事件）给历史检索用，不放进 `state/state.json`；`state/state.json` 里只有统计和情节摘要。工作记录是普通记忆页，路径 `worklog/<日期>/<仓库>`，在同一个 state.pages 里；journal 里每轮只记一条 `worklog-append` 增量，重放时叠成整页。',
    '- `state/state.json` 缓存带了整个 journal（全部设备）的条数 + 最后一条指纹；任一台设备写了新事件（或 git pull 拿到别人的），指纹对不上就整份重放。`PERSONA.md`、`USER.md` 启动 / 持久化时按汇总后的 state 重写。',
    '- 用 git 同步 `journal/` 后下一轮加载才会看到别人的事件；重放以全局 `(at, id)` 决定先后。边界：同一路径的整页 `page` / 同一 `episodeId` 并发写是整条后到覆盖，不是逐字段合并；设备时钟偏差也可能让先后判错。想两边都保留就用不同 path；工作记录已按日期 + 仓库分 path，且 `worklog-append` 按事件顺序追加，不整页覆盖。',
    '',
    '## 换位置 / 迁移',
    '',
    '1. 打开 DSH 主界面左侧「插件」正下方的「格·记忆」→ 日记与同步 → 存储仓库，填新路径并保存，然后重启 DSH。',
    '   - 支持 ~/.gezhi、%USERPROFILE%\\persona、$HOME/persona、${DSH_HOME}/persona。',
    '   - 新目录不存在会自动创建；路径不可用（比如指向了一个文件）会在保存时被拒绝。',
    '   - 旧版默认目录 ~/.personality 在升级后首次启动时会自动整体改名到 ~/.gezhi；显式配置过路径、新目录已存在或改名失败时不动，不会覆盖或合并。',
    '2. 换目录**不会自动搬旧数据**。要带着记忆走：先把旧目录整个拷到新位置（最好是 DSH 没在写的时候），再把「存储仓库」指过去并重启。',
    '3. 想回到默认仓库：把设置里的路径留空（或填 ~/.gezhi）保存并重启。',
    '4. 环境变量 DSH_PERSONALITY_DIR 优先级最高，会覆盖界面里保存的路径（临时切换或测试时用）。',
    '5. 旧版布局（v1：根目录的 `config.json`、`state.json`、`distill.json`、`user-review.json` 以及 `view/`）不需要手动搬：启动时会自动移到对应文件夹，再把 `PERSONA.md`、`USER.md`、`EXPORT.md` 放到根目录；目标已有同名文件时保留新文件，不覆盖。旧名 `PROFILE.md` 启动时自动改名为 `PERSONA.md`。',
    '',
    '## 备份 / 换机',
    '',
    '关掉 DSH 后整个目录拷走即可（含 skills/）；新机器上放到任意位置，把「存储仓库」指过去再启动。',
    '只拷 journal/ 也能恢复全部记忆：`state/state.json` 会重建，`PERSONA.md` 和 `USER.md` 会重写。',
    '',
  ].join('\n')
}

/**
 * 旧版自动生成的 README 仍指向 v1 布局（state.json、view/、根目录 config.json）时，
 * 换成新模板；用户自己改过（不再含旧模板特征）就原样保留。
 */
export function migrateStorageReadme(dataDir) {
  const file = join(dataDir, STORAGE_README_NAME)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return false
  }
  const looksLegacy = text.includes('| 重放缓存 | state.json |')
    && text.includes('| 人读投影 | view/PROFILE.md、view/USER.md |')
  // v2 早期模板（档案还叫 PROFILE.md）也一样换成新模板
  const looksOldProfileName = text.includes('| 人读投影 | `PROFILE.md`、`USER.md` |')
  if (!looksLegacy && !looksOldProfileName) return false
  writeFileSync(file, storageReadme(), 'utf8')
  return true
}

/** `<dataDir>/skills/README.md` 的模板：给以后打开仓库的人（或模型）看的技能写法。 */
export function skillsReadme() {
  return [
    '# 个人技能',
    '',
    '这是格·记忆仓库里的技能目录：放「说明书」，不放记忆。技能文件不写 journal，删了就是删了，不走遗忘流程。',
    '这份说明由插件在第一次使用时生成；之后它归你，插件不会覆盖。',
    '',
    '## 怎么放',
    '',
    '- 目录包：`<技能名>/SKILL.md`（这个目录里可以带自己的参考文件）。',
    '- 或扁平文件：`<技能名>.md`。',
    '- 本文件 `README.md` 是说明，不是技能；点（.）开头的文件和目录会被跳过。',
    '',
    '`SKILL.md` 的开头是一段 YAML frontmatter，`name` 和 `description` 必填：',
    '',
    '```markdown',
    '---',
    'name: weekly-review',
    'description: 每周复盘时使用：先看本周 journal，再列三件最重要的事。',
    '---',
    '',
    '正文写具体做法和步骤。',
    '```',
    '',
    '## 规则',
    '',
    '- `name` 只能是小写字母、数字、连字符；`description` 要写清「什么时候用」，模型靠它决定加不加载。',
    '- 可选字段：`whenToUse`；`disable-model-invocation: true` 禁止模型自动调用；`user-invocable: false` 禁止手动 `/技能名` 调用。',
    '- 写坏了（缺 frontmatter、缺字段、名字不合法）只会跳过这一项并记日志，不影响其它技能和插件。',
    '- 改完不用重启：DSH 的 skill 工具按需重新读取；不支持监听目录的平台每次查询都会重新扫描。',
    '- 迁移/备份：`skills/` 在格·记忆仓库里，整仓拷走时跟着走。记忆归记忆，技能归技能。',
    '',
  ].join('\n')
}

/**
 * 生成 `<dataDir>/README.md` 与 `<dataDir>/skills/README.md`，并确保 skills/ 存在。
 * 文件已存在就原样保留（用 wx 打开，连竞态下也不会覆盖）；旧仓库只缺哪个补哪个。
 * @returns {{ created: string[] }}
 */
export function ensureRepoScaffold(dataDir) {
  const readme = join(dataDir, STORAGE_README_NAME)
  const created = []
  try {
    writeFileSync(readme, storageReadme(), { encoding: 'utf8', flag: 'wx' })
    created.push(readme)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
  const skillsDir = join(dataDir, SKILLS_DIR_NAME)
  mkdirSync(skillsDir, { recursive: true })
  const skillsReadmePath = join(skillsDir, 'README.md')
  try {
    writeFileSync(skillsReadmePath, skillsReadme(), { encoding: 'utf8', flag: 'wx' })
    created.push(skillsReadmePath)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
  return { created }
}
