# 存储仓库分层、自定义路径与个人技能

> 2026-12-19。对照 [littleblacktong/dsh-plugin-memory](https://github.com/littleblacktong/dsh-plugin-memory) 的存储仓库分层整理，记录 dsh-gezhi 学到的做法、不照搬的部分，以及用户自定义存储仓库的行为边界；同一天把个人技能也收进了仓库。

## 一句话

`journal/` 是唯一真源；其余都是可以从事件流重放的缓存或人读投影。`skills/` 是用户手写的技能说明书，不是事件、也不参与重放。整个 `<dataDir>` 可以拷走、备份、交给 Git 同步，存放位置也能在设置页里改（保存后重启 DSH 生效）。

## 目录布局（v2）

2026-12-19 起把 JSON 收进各自的子目录，根目录只留用户能直接看懂的 Markdown：

```text
<dataDir>/
  README.md                             # 仓库自述 / 维护协议
  PERSONA.md  USER.md                   # 每次重放后重写的人读投影（PERSONA 旧名 PROFILE）
  EXPORT.md                             # 仅 persona_export 生成
  config/config.json                    # 可移植设置
  state/state.json                      # 重放缓存（gitignore）
  runtime/distill.json                  # 自动巩固计数
  runtime/user-review.json              # 用户模型自动整理计数
  runtime/growth-review.json            # 性格成长整理计数
  journal/<deviceId>/<YYYY-MM>.jsonl    # 唯一真源
  skills/                               # 个人技能
  index/vectors.json                    # 向量缓存（可选）
  exports/                              # 导出 zip（gitignore）
```

旧版（v1，根目录 `state.json` / `config.json` / `distill.json` / `user-review.json`、`view/*.md`、`view/exports/`）在启动时由 `migrateLayout()` 自动搬到 v2：只移动已知旧路径，目标已存在就不覆盖（旧文件留在原地）、`view/` 只搬走认识的文件后删空目录，用户自己放进去的文件保留；旧的 `README.md` 缺 v2 说明时升级，`.gitignore` 自动补上 v2 条目。v2 早期的人读档案 `PROFILE.md` 也在启动时改名为 `PERSONA.md`（目标已存在时保留目标、旧文件不动）；`.gitignore` 里的 `PROFILE.md` 行替换成 `PERSONA.md`。迁移幂等，失败只 warn 并继续启动。旧版本还在写 v1 时，启动迁移会先搬到 v2 再按 v2 读写。

## 分层

路径相对 `<dataDir>`（默认 `~/.gezhi`）：

| 层 | 路径 | 谁写 | 删了会怎样 | 进 Git |
|---|---|---|---|---|
| 真源 | `journal/<deviceId>/<YYYY-MM>.jsonl` | 每台设备只追加自己的目录 | —— | 是 |
| 重放缓存 | `state/state.json` | 启动 / 持久化时由 `loadState` 重放写入 | 下次从 journal 重建 | 否（`.gitignore`） |
| 人读投影 | `PERSONA.md`、`USER.md` | `render.js` 重放后重写 | 重新生成；**不要手改** | 否（`.gitignore`） |
| 导出文档 | `EXPORT.md` | `persona_export` 写入 | 下次导出重新生成 | 否（`.gitignore`） |
| 向量旁路 | `index/vectors.json` | 开启向量检索后的 embedding 缓存 | 自动重建（会重新请求服务） | 是（现状） |
| 运行计数 | `runtime/distill.json`、`runtime/user-review.json`、`runtime/growth-review.json` | 自动巩固的当日次数、依据核对的时间；用户模型与性格成长自动整理的次数与游标 | 归零重算，最多多跑几次 | 是（现状） |
| 个人技能 | `skills/<name>/SKILL.md` 或 `skills/<name>.md` | 用户手写；DSH 原生 skills 服务只读 | 就是没了（不进 journal、不走重放） | 是 |
| 可移植配置 | `config/config.json` | 设置页保存可移植键、启动迁移旧本机设置（也可手改） | 回默认值 | 是 |
| 仓库自述 | `README.md`、`skills/README.md` | 首次启动时 `ensureRepoScaffold` 生成（只补不覆盖） | 下次启动重新生成 | 是 |
| Git 配置 | `.gitattributes`、`.gitignore` | `ensureRepo`（缺失才写） | 重新生成 | 是 |

仓库之外：`$DSH_HOME/personality/device.json` 存本机 id。它跟着机器走，不在格·记忆仓库里。

为什么这样分：

- **事件溯源**让 `state/state.json` 永远能从 journal 算回来，所以它是缓存，冲突了重放一遍就好，不必进 Git；
- **每台设备只写自己的 journal 文件**，多端 `pull --rebase` 不会争同一批行；
- **PERSONA / USER 是给人看的镜子**，不是输入口；要改记忆走事件（`persona_remember` / `persona_forget` / 用户模型管理），这样改动才有日志、能被重放。
- **技能是说明书不是记忆**：它要跟着仓库走、随设备迁移，但不该进 `persona_recall` / `persona_digest` / `persona_forget`。所以放仓库里，却由 DSH 原生 skills 服务读取。

## 配置也分了层：仓库 `config/config.json` vs 本机 `personality.json`

以前所有改动都写 `$DSH_HOME/personality.json`（`DSH_PERSONALITY_CONFIG` 可改本机文件位置），整仓迁移时行为参数落在机器里。现在 `splitConfig()` 按叶子路径把配置拆成两半：

- **只留本机的 5 个键**（`LOCAL_ONLY_PATHS`）：`dataDir`、`dshHome`、`deviceId`、`journal.remote`、`memory.embedding.apiKey`。它们跟这台机器绑定或可能带凭据，设置页保存时写进 `$DSH_HOME/personality.json`，不随仓库走。
- **其余白名单设置都进仓库 `config/config.json`**：心情、注入长度、记忆 / 情节 / 巩固 / 依据核对等行为参数，也包括 `journal.git`、`journal.push`、`memory.embedding.baseUrl`、`memory.embedding.model`。`persona_export` 的 zip 只带这些可移植键（`bundle.js` 用 `splitConfig` 过滤）。所以别把凭据写进 `baseUrl`。
- **读的优先级**：默认值 ← 旧本机文件里的可移植键（兼容旧版）← 仓库 `config/config.json` 的可移植键 ← 本机 5 键 ← 构造插件时传入的 inline 配置；`DSH_PERSONALITY_DIR` 最后覆盖 `dataDir`（`DSH_HOME` 参与定位 `dshHome`，`DSH_PERSONALITY_CONFIG` 参与定位本机文件）。
- **保存拆分**：设置页 PUT 时，`local` 非空 → 本机文件；有 `dataDir` 时把 `portable` 写进 `join(resolveDataDir(patch.dataDir), 'config/config.json')`（即新目录），否则写当前 `cfg.configFile`。本机文件永远只写本地键。`onSaved` 收到拆分后的 patch 和写过的文件列表；若启动时开了 git，就用 `scheduleCommit(0, true)` 立刻 `commitAll` 一次（仓库里含 `config/config.json` 的改动一起提交，即使这次顺手关了 git 也会先提交）。注意同一次改了 `dataDir` 时，这次提交仍落在当前（旧）仓库，新目录的 `config/config.json` 要等重启后由新仓库接管。
- **启动迁移**（`migratePortableConfig`，在 `bootstrapData` 里、`ensureRepoScaffold` 之后）：旧 `personality.json` 里的可移植键「只补仓库缺失」地迁到 `<dataDir>/config/config.json`，然后把本机文件剥到只剩本机键。仓库已有同名键优先，不覆盖别的设备写过的值；仓库文件没有可移植设置时也写一份 `{}`。本机文件是坏 JSON → 跳过迁移并 warn，不丢原文件；`deviceId` 不迁（仍由 `$DSH_HOME/personality/device.json` 管）。
- **旧设备没升级就写**：旧代码仍会写本机文件里的可移植键；新版读取时本机可移植键只垫在「仓库缺这个键」的位置，仓库同名键优先。等旧设备也升级迁移即可。
- 生效：写入后 `reloadConfig()` 就地 `Object.assign(cfg, loadConfig(inline))`，下一轮生效；`dataDir`、`deviceId`、`journal.git` 等仍要重启（设置页保留「重启」标记）。

## 多设备怎么汇总成同一份格·记忆

每台设备只追加自己的 `journal/<deviceId>/<YYYY-MM>.jsonl`，但加载从来不是只读自己那份。`scanEvents` 遍历 `journal/` 下全部设备目录：

1. **读全量**：所有 `*.jsonl` 的每一行都解析；坏行 / 半行跳过并计入 `stats.bad`，不让一行坏数据卡住重放。
2. **去重**：同一个事件 `id` 只留第一次见到的那份（重复抄写或同一条被两条路径带进来只算一次）。
3. **全局排序**：按事件 `at` 的时间戳升序；同一时刻按 `id` 字典序，保证所有设备重放顺序一致。
4. **重放**：`fold(events)` 顺序应用事件，得到**同一份** state——格（seed / rename）、六轴性格（growth / shift）、心情（affect）、关系（bond / intimacy）、记忆页（page / worklog-append / pin / fold / invalidate）、观察、召回计数、遗忘、情节摘要（episode）、里程碑都在里面。折叠 / 遗忘等也按全局 (at, id) 生效：晚发生的事件覆盖早的，换台设备看到的是同一个结果。
5. **哪些不在 state 里**：对话原文只写成 `message` 事件落在 journal 里给历史检索用，重放时只校验 `text`、不写进 state（`state/state.json` 不为聊天记录膨胀）；工作记录不是单独目录，而是普通记忆页，路径 `worklog/<日期>/<仓库>`，放在同一份 `state.pages` 里；新写入的 `worklog-append` 只带本轮片段，重放时叠成整页；`PERSONA.md`、`USER.md` 是重放结果的人读投影。
6. **缓存戳覆盖全部设备**：`state/state.json` 的 `meta.journal` 记的是全 journal 的 `{count, lastId, lastAt}`（去重、排序后的），不是单设备指纹。任一台设备写了新事件、或 git pull 拿到别人设备的新行，戳对不上 → `loadState` 整份重放（`rebuilt: true`），重放后 `saveState` 写回缓存。第二次没有变化则 `cached: true` 直接读。
7. **多端同步**：`git pull --rebase` 后下一轮 `refresh`（或重启）就能看到别的设备的事件，无需手改 state。`PERSONA.md` / `USER.md` 按汇总 state 重写。若两台设备给同一路径写了不同的记忆页，重放以事件时间为准（后写的赢），不会出现两个格。

逐个回答「这些最后怎么汇总」：

| 你关心的 | 落在哪 | 多设备后怎么得到同一份 |
|---|---|---|
| 格·记忆（名字 / 性别 / 称呼） | `seed` / `rename` 事件 | 都重放进同一个 `state.profile`；名字等标量后到者覆盖 |
| 性格 | `growth` / `shift` 事件 | 按全局 (at, id) 顺序在同一个 `state.traits` 上累加；shift 的冷却仍看全局事件时间 |
| 心情 | `affect` 事件 | 所有设备的信号按全局时间依次喂给同一份 `state.mood`，重放时按事件时间衰减；不是各算各的 |
| 关系 | `bond`（up / down / rift / mend）事件 | 同一个 `state.bond` / `state.intimacy`，顺序累积 |
| 记忆页 | `page` / `worklog-append` / `pin` / `fold` / `invalidate` / `forget` | 同一个 `state.pages[path]`，同一路径就是同一页；`worklog-append` 按顺序追加本轮片段并裁剪，折叠源页标 `supersededBy`，全局事件流决定先后 |
| 观察 | `observation` / `observation-drop` / `observation-clear` | 同一个 `state.observations` |
| 召回 / 折叠 / 遗忘 | `recall` / `fold` / `forget` 事件 | 直接改汇总后的同一页：`recallCount` 累加，fold 汇总到 `into`，forget 写 `forgottenAt`；之后的 `page` / `worklog-append` 仍可复活覆盖 |
| 对话记录 | journal 里的 `message` 事件 | `scanEvents` 把所有设备文件的行拼成同一事件流、按 id 去重，供历史检索 / 向量使用；重放不把它写进 state（只计统计） |
| 工作记录 | 普通记忆页，`path = worklog/<日期>/<仓库>` | 同一个 `state.pages[path]`；每条 `worklog-append` 只带本轮片段，重放按全局事件顺序累加、裁剪，两台设备同一天同一仓库的追加都会保留 |
| 情节摘要 | `episode` 事件（`episodeId`） | 同一个 `state.episodes[episodeId]`，后来的事件覆盖同 id 摘要 |
| 里程碑 | 重放中由 bond / growth / shift 派生，另有 `milestone` 事件 | 同一份 `state.milestones` |

边界（如实说明）：这是「全量事件 + 确定性顺序重放」，不是数据库或 CRDT。`page` / `episode` 是整条异步事件，后一条整页覆盖；没有逐字段自动合并，也没有向量时钟。两台设备时钟偏差会让「谁后写」判错；同一路径两边并发写整页会丢一边的版本（journal 里仍保留两条事件，可追溯）。工作记录是例外：`worklog-append` 是逐段追加的，但两台设备同时写到同一页时仍按事件时间排序，而不是实时合并。想让某类数据两边都保留，整页数据要用不同 `path`（工作记录已按日期+仓库分 path）。`message` 事件以 journal 原文为准，`state/state.json` 不放原文。

## 个人技能（skills/）：为什么在仓库里、怎么接的

DSH 原生的技能默认在用户全局 `~/.dsh/skills`、项目 `.dsh/skills` 等位置；那些不在格·记忆仓库里，换设备 / 整仓迁移不会跟着走。我们把 `<dataDir>/skills/` 注册成 DSH skills 服务的一个 provider：

- **不复制、不符号链接、不另存一份**：DSH 的 skills 注册表本来就可以挂多个 provider（它自己的 `skill-filesystem` 也是这么挂的）。我们通过可选的 `ctx.inject(['skills'])` 调 `ctx.skills.registerProvider(control => createRepoSkillProvider(...))`，和官方 provider 并列；宿主没有 skills 服务、旧版 DSH 或注册失败时只 warn，其余功能照常。
- **Provider 名与优先级**：`name = 'personality-repo'`，`source = 'personality-repo'`，`rank = 300`（与官方 custom 目录同级；项目级 100/200 优先，用户全局 400/500 靠后）。同层重名由 DSH 注册表判冲突。
- **布局**：`skills/<技能名>/SKILL.md`（可带该目录内的参考文件）或扁平 `skills/<技能名>.md`；`skills/README.md`、点开头的文件和目录、没有 `SKILL.md` 的子目录都跳过。`name` 取 frontmatter，不要求与目录名一致。
- **约定**：frontmatter 必填 `name`（kebab-case）与 `description`；可选 `whenToUse`、`disable-model-invocation: true`（模型不自动调用）、`user-invocable: false`（不能手动 `/技能名`）；旧字段 `modelInvocable` / `disableModelInvocation` 等会报错并跳过该文件。解析器只实现技能常用 YAML 子集（标量、引号、`|` / `>` 块、注释），零依赖。
- **刷新**：注册 provider 时 DSH 给 `{ signal, invalidate }`。provider 在技能目录上挂递归 `fs.watch`（防抖 120ms），变化就调 `invalidate()` 让注册表重新收集；`get()` 每次都现读文件。平台不支持递归监听时 `list()` 返回 `complete: false`，注册表不缓存、每次重扫；watcher 出错 / 目录暂时消失也走这条退路。`signal` abort 或 dispose 时关闭 watcher 和 timer。
- **迁移**：整仓拷贝本来就包含 `skills/`；`persona_export` 的 zip 也会带上 `skills/` 下的技能文件（根上的 `skills/README.md` 脚手架不重复打包）。

没做的：技能扫描不进 journal、不生成事件、不参与状态 / 向量 / prompt 注入；没有技能管理 UI（直接编辑文件就是维护方式）。以后若要在设置页里编辑 / 启停技能，再单独做，不拿记忆那套写入口。

## 从 dsh-plugin-memory 学到的

1. **仓库自描述**：参考仓在每个仓库里放一份 schema / README，打开目录就知道哪层是真源、哪层可删，还写清怎么记、怎么忆、怎么忘。我们以前没有；现在启动时补 `<dataDir>/README.md`，写清分层、迁移方式、git 边界和一份维护协议（对应参考仓的 `MEMORY.md`）。
2. **只补缺失，不覆盖用户文件**：脚手架式写入（参考仓的 `ensureMemoryScaffold`）。我们的 `ensureRepoScaffold` 用 `flag: 'wx'` 打开，文件存在就原样保留，用户改过的 README 不会被冲掉。
3. **跨平台路径展开**：用户可以在路径里写 `~`、`$HOME`、`${DSH_HOME}`、`%USERPROFILE%`。我们新增 `src/paths.js`，规则与参考仓一致：只展开开头的 `~`，未知变量原样保留，Windows 环境变量名大小写不敏感（显式传入的 env 也按这个规则查找）。
4. **存储位置是用户资产**：不再只藏在 JSON 里；设置页「日记与同步 → 存储仓库」直接能改，缓存不写进默认家目录的人也能用。
5. **迁移就是拷目录 + 改配置**：不发明导出迁移格式；整个目录拷走，把「存储仓库」指过去，重启即可。只拷 `journal/` 也能恢复。

## 没有照搬的

- **Markdown 当唯一真源**：参考仓的页就是磁盘上的 markdown。我们仍然以事件流为真源——PERSONA / USER 是投影，手改会在下一次重放时被覆盖。
- **即时热切换存储目录**：参考仓的读取路径每次按当前 `memoryDir` 解析，所以设置一存就切。我们的 `state` 内核、向量同步、巩固计数、工具闭包在启动时都拿到了 `dataDir`，即时切会让一半模块写新目录、一半写旧目录（脑裂）。所以保存时只校验 + 落盘，并在界面上标「重启」；重启后所有模块统一换到新目录。
- **分类子目录 / 单独的索引文件**：我们的层级已经由 `personaPaths` 固定，页的分类在事件数据里，不靠目录表达。

## 自定义路径的行为

- 入口：DSH 主界面左侧「插件」正下方的「格·记忆」→ 日记与同步 → 存储仓库（配置键 `dataDir`）。
- 展开：`~`、`$VAR`、`${VAR}`、`%VAR%`。只展开路径开头的 `~`；未知变量原样保留。
- 空白（或非字符串）回退默认 `~/.gezhi`；环境变量 `DSH_PERSONALITY_DIR` 优先级最高，会盖过界面里保存的值（临时切换 / 测试用）。
- 保存时 `validateDataDir`（`src/settings.js`）会先展开、尝试创建目录、确认它是目录；指向已有文件或无法创建时返回 400 并说明原因，**不写配置**。
- 保存成功后要重启 DSH 才切换；重启前运行中的模块仍用启动时那个目录。
- **不会自动搬旧数据**：新目录里没有 journal 就从空白开始。要保留记忆，先把旧目录整个拷到新位置（最好在 DSH 没写的时候），再把「存储仓库」指过去并重启。
- **旧版默认目录升级时会自动迁一次**：旧版默认 `~/.personality` 在升级后首次启动时，如果当前生效的存储目录就是新默认 `~/.gezhi`、旧目录存在且 `~/.gezhi` 还不存在，就整体改名迁到 `~/.gezhi`。显式指向旧路径或自定义路径不动；目标已存在时跳过，不覆盖也不合并；改名失败只告警，继续用旧目录。
- 启动时 `bootstrapData` 先调 `migrateLayout` 把 v1 旧目录搬到 v2，再建好 `journal/`、`config/`、`state/`、`runtime/`、`skills/`（`index/`、`exports/` 用到时才建），生成仓库根目录 `README.md` 与 `skills/README.md`；失败只 warn，不阻断插件启动。旧仓库升级时只补缺的文件，不覆盖用户已有的 README 或技能。

## 后续可以再做

- 换路径时给一个「旧仓库有数据、新目录是空的」的提示（现在只有设置页文案提醒）。
- 一键迁移 / 拷贝旧仓库（要处理运行中写入与跨盘失败，别在对话回合里硬做）。
- 如果真需要热切换，把各模块的 `dataDir` 从启动参数改成 getter，再统一改绑；在此之前保持重启生效。
- 个人技能的管理 UI（列出、启停、跳转编辑）可以先不做；现在编辑文件 + 原生 skill 工具已经够用。

## 代码位置

- `src/paths.js` — `expandPath`
- `src/layout.js` — v2/v1 路径表 `layoutPaths` / `LEGACY_LAYOUT` / `repoConfigPath`
- `src/migrateLayout.js` — `migrateLayout`（启动时 v1 → v2 一次性迁移，幂等）
- `src/store.js` — `personaPaths`（委托给 `layoutPaths`）、`ensureDirs`
- `src/scaffold.js` — `storageReadme` / `skillsReadme` / `ensureRepoScaffold`
- `src/skills.js` — `parseSkillMarkdown` / `scanRepoSkills` / `createRepoSkillProvider` / `registerRepoSkills`
- `src/store.js` — `personaPaths(...).skills`
- `src/bundle.js` — `buildExportFiles`（把 `skills/` 打包进导出 zip）
- `index.js` — 启动时调用 `registerRepoSkills(ctx, { skillsDir: paths.skills, log })`
- `src/config.js` — `resolveDataDir` / `loadConfig`
- `src/config.js` — `splitConfig` / `LOCAL_ONLY_PATHS` / `migratePortableConfig`（配置分层与启动迁移）；`src/wire/bootstrap.js` 调迁移
- `src/wire/settingsApi.js` — `saveSettings` 拆分保存与 `onSaved`（只提交仓库 `config/config.json`）
- `src/render.js` / `src/prompt.js` 等只读 `cfg`，热重载后下一轮读到新值
- `src/settings.js` — `validateDataDir` / 设置接口 PUT 校验
- `src/wire/bootstrap.js` — 启动时先迁移旧布局再生成仓库说明
- `client/client.js` — 设置页 `storage` 分节与 `dataDir` 行
- 测试：`test/skills.test.js`、`test/storage.test.js`、`test/zip.test.js`、`test/settings.test.js`、`test/client.test.js`、`test/settings-sync.test.js`、`test/config.test.js`（含迁移）、`test/config-routing.test.js`（保存拆分）、`test/multi-device.test.js`（多设备汇总）
