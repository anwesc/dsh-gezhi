# dsh-personality（人格）

人格：从名字开始，慢慢长成自己的插件。**性格是慢变量，心情是快变量，语气是它们的投影。**

它不替你记流水账：只记你明说值得记的，和它自己整理过的；剩下的就是让"我"随长期相处慢慢变成一个有脾气、有状态的家伙：
初始只有名字 / 性别 / 它对你的称呼，其余全靠你们聊出来。

当前版本 **v0.4.0**。在 DSH 主界面左侧「插件」正下方的「人格记忆」里调整称呼、主动消息、记忆检索和日记同步。这个版本重新整理了[人格记忆](#人格记忆)，并减少了向量检索的重复计算。详见[更新记录](#更新记录)。

---

## 它做什么

- 每次你说话，它给这轮对话打个"情绪标签"（表扬、责备、着急、玩笑、深夜、很长的输入…），写成一条 `affect` 事件。
- 所有事件追加到 journal（append-only），状态是**重放**出来的，不是直接改的 —— 所以历史永远查得清、改得回。
- 重放结果投影成两块：
  - 给模型看的注入块（人格 + 心情 + 这一档怎么说话 + 记忆索引 + 关于老大的观察）；
  - 给你看的 `PROFILE.md`（人话版，随时翻）和 `USER.md`（用户模型，可以单独拿走），都放在仓库根目录。
- 记忆也是事件（`page`）：只记值得记的事，索引每轮带几行，剩下的靠召回和折叠（见「记忆」）；自动工作记录用 `worklog-append`，每条只记本轮增量。
- 连续对话会归纳成「一段事」（`episode`，见「情节」）：只存摘要，全文仍在 `message` 事件里。
- 心情有 6 小时半衰期，会自己回到基线；性格只能靠"证据"慢慢长，且限速；重大事件走关系台阶与稀有突变，疙瘩会随道歉 / 示好一点点凉（见「关系与突变」）。

## 它不做什么

- 不记聊天流水：记忆页只在你明确要它记（`persona_remember`）或整理旧页（`persona_digest`）时写；也没有向量检索，靠标签 / 路径 / 关键词和页间互链。
- 不自动改性格（`growth` 事件的写入通道还没开；突变 `shift` 只能由模型显式调工具，且 7 天冷却）。
- 不偷偷改你的记忆：自动巩固和用户模型整理各有开关与每日上限，失败什么都不写；要不要压、怎么压仍由当前对话决定（见「记忆」）。
- 不做云盘同步（只走 git，见下）。
- 不因为你心情不好就编事实 —— 注入块里写死了"不确定就说不确定"优先于任何档位。

---

## 安装

发布到 npm 后：

```bash
npm install dsh-personality
```

v0.1.0 还没发到 npm，先从 GitHub 装：

```bash
npm install "github:anwesc/dsh-personality"
```

本地开发时也可以直接指向目录：

```bash
npm install "D:/01_Code/github/dsh-personality"
```

> 插件叫「人格」，配置、数据目录、接口也统一用 personality 命名：`$DSH_HOME/personality.json`、`~/.personality`、`/dsh-personality/config`。只有内部数据模型还叫 *persona*（人格），所以工具前缀是 `persona_*`——它描述的是「记的是人格数据」，不是产品名。

或在 DSH 里用 `plugin_manager install_bundle` / 插件市场装进 current profile。
装完重启 DSH，插件会自己出现（`cordis.patch.yml` 里 insert 了 `persona`，不带 config，方便你在设置页改）。

## 第一次用

什么都不用配。开一轮对话，它会问你想让它叫什么 —— 回答后它调 `persona_seed` 出生，之后名字就定了。
想改名字只能 `persona_reset(scope: "all")` 回到出生前，这是刻意的：名字是身份，不是设置项。

---

## 数据在哪

```
<dataDir>/                              ← 人格仓库（默认 ~/.personality；设置页可改）
  README.md                             ← 仓库自述：首次启动生成，之后不覆盖
  PROFILE.md                            ← 人读投影：人格档案（根目录，勿手改）
  USER.md                               ← 用户模型：只收 subject=user 的观察，可单独拷走
  EXPORT.md                             ← persona_export 的 Markdown 导出（导出后才有）
  journal/
    <deviceId>/
      2026-11.jsonl                     ← 唯一真源：事件流，每台设备只写自己目录
  config/config.json                    ← 可移植设置：心情、记忆、注入长度等，跟着仓库走
  state/state.json                      ← 重放缓存（journal 变了自动重建）
  runtime/distill.json                  ← 自动巩固 / 依据核对的运行计数
  runtime/user-review.json              ← 用户模型自动整理的当日次数与上次整理回合
  index/vectors.json                    ← 可选的向量旁路（开了向量检索才有）
  exports/                              ← persona_export 的整包 zip（导出后才有）
  skills/README.md                      ← 个人技能说明：首次启动生成，之后不覆盖
  skills/<name>/SKILL.md                ← 个人技能（说明书）：DSH 原生 skill 工具按需加载，不写 journal
  .gitattributes / .gitignore           ← 自动创建

$DSH_HOME/personality/device.json       ← 本机 id，不在仓库里
```

`state/`、根目录的 `PROFILE.md` / `USER.md` / `EXPORT.md` 和 `exports/` 都在 `.gitignore` 里 —— 它们是投影或导出，冲突了重放一遍就好，不进仓库就不会有冲突。唯一真源只有 `journal/`：备份、换机、同步带上整个目录；只拷 `journal/` 也能恢复全部记忆。`skills/` 是个例外层：个人技能是用户手写的说明书，不写 journal、不参与重放，靠 DSH 原生 skill 工具加载（见下节「个人技能」）。`config/config.json` 放可移植设置，跟仓库一起走；本机专属的 5 个键留在仓库外（见「配置」）。分层与取舍见 [docs/storage.md](docs/storage.md)。

**换仓库**：在设置页「日记与同步 → 存储仓库」填目录，保存后重启 DSH 生效。支持 `~`、`$VAR`、`${VAR}`、`%VAR%`；空白回退默认目录，新目录不存在会自动创建。**换目录不会自动搬旧数据**——要保留记忆，先把旧目录整个拷到新位置，再把「存储仓库」指过去。整仓迁移时 `config/config.json` 一起走，行为和记忆一起到新设备。

**多设备汇总**：每台设备只写自己的 `journal/<deviceId>/`，但每次加载都扫描**所有设备目录**、按事件 id 去重、按 `(at, id)` 全局排序后重放进同一份 state——人格、心情、关系、记忆页、观察、召回 / 折叠 / 遗忘、情节摘要和里程碑都是汇总结果。`state/state.json` 的缓存戳覆盖全部设备，任何一台写了新事件（或 pull 到新提交）就整份重放；`message` 原文只留在 journal 里供检索，不塞进 state；工作记录是普通记忆页 `worklog/<日期>/<仓库>`，journal 里用 `worklog-append` 增量事件记入。

事件长这样（一行一条）：

```json
{"id":"laptop-a1b2-20261104T113543123-001-9f3e","at":"2026-11-04T11:35:43+08:00","kind":"affect","signal":{"v":0.3,"e":0.1,"t":-0.1},"why":["praise"],"role":"user"}
```

`kind`：`seed` / `affect` / `bond` / `shift` / `growth` / `page` / `worklog-append` / `recall` / `fold` / `forget` / `pin` / `reset` / `milestone` / `message` / `episode` / `observation`。

> id 里带毫秒和进程内序号：同一秒内连写两条也不会被重放成乱序。

## 配置

配置分成两份，按「能不能跟人走」分层：

- **仓库的 `<dataDir>/config/config.json`**：可移植的行为设置（心情、注入长度、记忆 / 情节 / 巩固 / 依据核对、`journal.git` / `journal.push`、`memory.embedding.baseUrl` / `model` 等）。它跟着仓库备份、迁移，换设备后还在。
- **本机的 `$DSH_HOME/personality.json`**（默认 `~/.dsh/personality.json`）：只保留 5 个跟这台机器绑定或可能带凭据的键——`dataDir`、`dshHome`、`deviceId`、`journal.remote`、`memory.embedding.apiKey`。设置页保存时自动写到这里，不进仓库；`persona_export` 也不会带上它们（别把凭据写进 `baseUrl`）。

读的优先级：默认值 ← 旧本机文件里遗留的可移植键 ← 仓库 `config/config.json` 的可移植键 ← 本机 5 键 ← 传入的 inline 配置。旧版用户不用手改：启动时 `migratePortableConfig` 会把旧本机文件里的可移植键「只补仓库缺失」地迁进 `<dataDir>/config/config.json`，再把本机文件剥到只剩 5 键（坏 JSON 跳过迁移、不丢原文件）。旧布局根目录的 `config.json` 也会在启动时一次性搬到 `config/config.json`。

只写你想改的键，其余用默认值。本机文件例如：

```json
{
  "dataDir": "~/.personality",
  "journal": { "remote": "" }
}
```

仓库的 `<dataDir>/config/config.json` 例如：

```json
{
  "journal": { "git": true, "push": false },
  "mood": { "debounceMs": 2000, "halfLifeHours": 6 },
  "bond": { "autoGrow": true, "minTurnsPerLevel": 20, "minDaysPerLevel": 2 },
  "memory": { "indexMaxLines": 8, "globalMaxLines": 6, "foldEveryTurns": 30 }
}
```

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉后插件完全不介入 |
| `dataDir` | `~/.personality` | 人格仓库根目录（git 仓库根）。支持 `~`、`$VAR`、`${VAR}`、`%VAR%`；空白回退默认；保存后重启生效，新目录会自动创建 |
| `deviceId` | 自动 | 本机 id，写进 `$DSH_HOME/personality/device.json`；一般别手填 |
| `userName` | `老大` | 默认怎么称呼用户；出生（seed）时它自己问到的称呼优先 |
| `journal.git` | `true` | 是否在数据目录做 git 提交 |
| `journal.push` | `false` | 是否 push 到远端（远端要你自己先配好） |
| `journal.remote` | `""` | 传了就先 `git remote add origin <url>` |
| `journal.commitDebounceMs` | `5000` | 合并频繁写入，攒一会儿再提交 |
| `journal.pushDebounceMs` | `60000` | 提交后攒多久再推，连聊几轮只推一次 |
| `journal.recordMessages` | `true` | 每条消息进 journal 供检索；敏感内容只存占位 |
| `journal.pullTimeoutMs` | `20000` | git 拉取/推送的超时 |
| `mood.debounceMs` | `2000` | 心情状态写盘的防抖 |
| `mood.halfLifeHours` | `6` | 心情回基线的时间尺度 |
| `bond.autoGrow` | `true` | 达到关系门槛时自动走近一级；关掉后只能手动调 `persona_bond` |
| `bond.minTurnsPerLevel` | `20` | 关系升一级至少隔多少轮（从上次成级变化算起） |
| `bond.minDaysPerLevel` | `2` | 关系升一级至少隔多少天（与轮次门槛同时满足） |
| `prompt.maxChars` | `1600` | 注入块长度上限（超了按段落优先级丢，最后才硬截） |
| `prompt.userMaxChars` | `400` | 用户模型块上限；设 0 等于关掉这一块 |
| `prompt.custom` | `""` | 用户自定义补充，接在人格块最后；最多 800 字，独立预算，不占 `prompt.maxChars` |
| `userReview.enabled` | `true` | 用户模型自动整理观察的总开关；关掉后仍可在用户模型卡片里手动「整理一次」 |
| `userReview.everyTurns` | `20` | 距上次整理满多少轮就整理一次；`0` 表示不按轮次 |
| `userReview.idleMinutes` | `10` | 对话空闲多少分钟后整理一次；`0` 表示不按空闲 |
| `memory.halfLifeDays` | `21` | 记忆强度半衰期 |
| `memory.indexMaxLines` | `8` | 当前工作区索引最多几行摘要 |
| `memory.indexMaxChars` | `900` | 当前工作区索引字数上限 |
| `memory.globalMaxLines` | `6` | 全局索引最多几行摘要（跨工作区的偏好、约定、长期判断） |
| `memory.globalMaxChars` | `600` | 全局索引字数上限 |
| `memory.autoLinkNeighbors` | `3` | 同标签的页自动连几个邻居；`0` 表示只认手写的 links |
| `memory.strongThreshold` | `0.5` | 高于这个强度每轮都在索引里 |
| `memory.hideBelow` | `0.2` | 低于这个强度退出索引 |
| `memory.foldAfterDays` | `30` | 多久没召回进折叠候选 |
| `memory.foldBelowStrength` | `0.4` | 折叠候选的强度门槛 |
| `memory.foldMinGroup` | `3` | 同标签至少几条才提示整理 |
| `memory.foldEveryTurns` | `30` | 每多少轮提一次整理 |
| `memory.loopEveryTurns` | `20` | 每多少轮提一次「上次没接上」 |
| `memory.weakRecallHours` | `6` | 同一页弱召回的冷却 |
| `memory.nudgeEnabled` | `true` | 用户说到长期偏好/约定时，提一句要不要记 |
| `memory.nudgeCooldownMinutes` | `30` | 两次提醒之间的冷却 |
| `memory.nudgeRecentWriteHours` | `24` | 最近写过记忆就不提醒 |
| `memory.nudgeMaxPerSession` | `0` | 每次会话提醒上限；0 表示不限 |
| `memory.autoObservation` | `true` | 你说出偏好/习惯/约定/边界时，自动记一条低置信度观察 |
| `memory.autoDefrag` | `true` | 索引满、有页排不进来时，自动把同标签的冷页合成摘要（不调模型） |
| `memory.gateEnabled` | `true` | 写入门控：一次性的事、猜的、模糊评价直接拦下（工具可 force 覆盖） |
| `memory.gateMinConfidence` | `0.7` | 观察类低于这个置信度又没原话证据，不写 |
| `memory.recallEnabled` | `true` | 从全量对话里按字面召回相关片段 |
| `memory.recallMaxLines` | `2` | 每次最多注入几条相关片段；0 表示不注入 |
| `memory.embedding.enabled` | `false` | 开启向量检索（会把对话原文发给下面的服务） |
| `memory.embedding.baseUrl` | `""` | OpenAI 兼容地址，如 `https://api.siliconflow.cn/v1` |
| `memory.embedding.model` | `""` | embedding 模型名，如 `BAAI/bge-m3` |
| `memory.embedding.dims` | `0` | 向量维度；0 表示以第一次返回为准 |
| `memory.embedding.timeoutMs` | `8000` | 单次请求超时 |
| `proactive.enabled` | `true` | 允许它在对话安静下来后主动说一句 |
| `proactive.minMinutes` | `40` | 两次主动开口的最短间隔（分钟） |
| `proactive.maxMinutes` | `120` | 两次主动开口的最长间隔（分钟），实际在这区间随机 |
| `proactive.maxPerSession` | `2` | 一次会话最多主动几次；`0` 表示不限 |
| `proactive.cooldownSeconds` | `180` | 跨插件共享冷却：别的插件刚说过话就让一让 |
| `proactive.minStrength` | `0.35` | 低于这个强度的记忆不主动提 |
| `proactive.rementionDays` | `14` | 同一条记忆隔多少天才能再主动提 |
| `proactive.sessionTtlDays` | `7` | 会话级开关记多久；`0` 表示永不过期 |
| `worklog.enabled` | `true` | 一轮里改过文件、跑过命令，就自动留一条工作记录 |
| `worklog.minActions` | `2` | 至少几步才记；少于这个数当作查询或闲聊 |
| `episode.enabled` | `true` | 把连续对话归纳成一段情节（只存摘要） |
| `episode.gapMinutes` | `20` | 相邻两条消息隔这么久就封上一段 |
| `distill.enabled` | `true` | 空闲时自动把冷记忆压成摘要 |
| `distill.idleMinutes` | `10` | 安静多久才动手 |
| `distill.maxPerDay` | `2` | 一天最多跑几次 |
| `basis.enabled` | `true` | 挂了代码位置的记忆，定时核对还成不成立 |
| `basis.checkMinutes` | `60` | 多久巡一次（0 = 不巡） |
| `basis.maxReviews` | `1` | 一次最多让模型复核几条（0 = 只标记不复核） |

环境变量：`DSH_PERSONALITY_DIR`（换数据目录，优先级最高）、`DSH_PERSONALITY_CONFIG`（换本机配置文件路径）。

边界情况按"宁可少做"处理：被 `enabled: false` 关掉时不注册任何东西；目录写不进去就一直 warn，不会让一轮对话失败。

## 人格记忆

打开 DSH 主界面左侧栏，点「插件」正下方的「人格记忆」。70 个配置项分为五组，原有配置键不变。

顶部名片显示人格名称、心情和统计。展开「运行详情」可查看事件总数、设备 ID 和路径。首次取名请在对话中完成。之后点名字旁的「改名」，输入 1–32 个字符并点「确认改名」。名称单独写入事件流，下一轮对话生效，不重置记忆、性格、心情或关系，也不提交其他设置。

| 分组 | 在这里调整 |
|---|---|
| 人格与心情 | 总开关、默认称呼、心情恢复速度、关系成长节奏、人格与用户模型的注入长度、自定义补充。首次引导时记录的称呼优先于默认称呼。 |
| 主动开口 | 主动消息的间隔和次数、写记忆提醒、自动草稿、写入门控。 |
| 记忆 | 全局 / 当前工作区两块记忆索引的行数与字数、历史对话检索、向量服务、旧记忆整理。 |
| 日记与同步 | 存储仓库位置、对话记录、工作记录、情节分段、Git 提交和推送。 |
| 高级设置 | 调试日志、阈值、冷却时间、向量维度与超时、自动巩固、依据核对等。 |

**查找设置**：宽屏一次显示一组，窄屏可点分组跳转或展开卡片。搜索框按标签、键名或说明筛选，导航只列出匹配组。高级设置默认收起，直接搜「常驻阈值」也能找到。

**保存与撤销**：保存时把改过的键按层合并——本机 5 键进 `$DSH_HOME/personality.json`，其余可移植键进 `<dataDir>/config/config.json`；同一笔保存里改了存储仓库（`dataDir`）时，可移植键写进新目录的 `config/config.json`，本机只记新路径。启动时开了 git 的话，保存后会立刻提交一次仓库改动（`commitAll`，含 `config/config.json`；若同次换了 `dataDir`，这次提交仍落在旧仓库，新目录等重启后接管）。清空数字会阻止保存；如果要设为零，请在允许的范围内明确输入 `0`。保存期间继续编辑的内容会保留为未保存改动。「撤销」恢复到上次读取或保存的值。

**自定义补充与预览**：「自定义补充」最多 800 字，每轮接在人格块最后，按自己的预算裁剪，不会因为调小「注入上限」被丢掉。设置页有「当前提示词预览」卡片：展开可看当前已保存配置下的人格块和用户模型块原文，保存后刷新；预览不含每轮按会话动态加入的回忆、情节和提醒。

**生效时间**：多数设置下一轮生效。标有「重启」的项保存后需重启 DSH；重新打开设置页仍会提示，改回插件启动时的值并保存即可消除该项提示。`deviceId` 不在界面中提供，请在配置文件中修改并重启。存储仓库路径也标「重启」：保存时会校验路径并创建新目录，但运行中的状态、向量、工具还握着旧路径，重启后才统一切过去。

---

## 性格与心情

**六轴**，全从 0.5 起步：温度 `warmth`、主动 `initiative`、严谨 `rigor`、活泼 `liveliness`、直接 `directness`、依恋 `attachment`。

**成长护栏**（`src/traits.js`）：

- 出生后至少 20 轮 + 满 24 小时才可能长；
- 单次 `|Δ| ≤ 0.03`，每天累计 `≤ 0.06`；
- 必须带 `evidence`（哪句话让你这么觉得）；
- `pinned` 的轴锁死；越往高处阻力越大（`1/(1+0.1n)`）；
- 跨过 0.1 刻度会写 `milestone`，里程碑进注入块和 PROFILE.md。

**心情**是三维：愉悦 `v` / 精力 `e` / 紧绷 `t`，基线由性格决定，每 6 小时衰减一半路程。

**六档表达**（按优先级从上往下判）：

| 档位 | 条件 | 语气 |
|---|---|---|
| `tense` | `t > 0.65` | 收紧、短、先确认再动手 |
| `low` | `v < 0.35` | 安静、少说话、不硬撑 |
| `tired` | `e < 0.35` | 短句、不铺陈、别加戏 |
| `excited` | `v > 0.7` 且 `e > 0.6` | 可以外放一点，但不吹 |
| `relaxed` | `e > 0.55` 且 `t < 0.45` | 松一点、可以顺着聊 |
| `focused` | 其余 | 结论先行、≤3 条、给下一步 |

档位只影响**怎么说**，不影响**说什么**。

## 关系与突变（重大事件）

性格是慢变量，但"某件事改变了什么"是真实存在的。这里分两层，互不越界：

**关系层**（`src/bond.js`）：`生疏 → 熟络 → 亲近 → 信任` 四级台阶。

- 升一级：距上次关系变化 ≥20 轮 **且** ≥2 天（默认，可用 `bond.minTurnsPerLevel` / `bond.minDaysPerLevel` 调），之间有未解的疙瘩就不能升；
- 默认会**自动成长**（`bond.autoGrow: true`）：启动时和每条消息处理完后都会检查门槛，达标就自己写一条 `up` 事件，并把计时的起点挪到这一刻；关掉后只能手动调 `persona_bond`；
- 退一级 = 掉一级 **并**留一道疙瘩；也可以只留疙瘩不掉级（`rift`）；
- 疙瘩分轻重（热度 0–1），**随对话一点点凉**（`mend` 事件）：老大道歉一句话浇 0.3、示好/给台阶浇 0.2、我道歉浇 0.15；浇空了才算解开，解开会写一条里程碑；
- 也可以一次性"把话说开了"（`repair`，仍需证据）；
- 但没人理它，它**不会自己好**——没有按时间自动消退，晾着就一直在；道歉 / 示好把疙瘩浇空（`mend`）或 `repair` 只会解开疙瘩，不再重置关系的计时起点；
- 每级给亲密度 +0.06，疙瘩最多扣 0.12（按热度打折）—— 信任掉得比涨得快；
- 关系变化会写进 PROFILE.md 的「关系」段和里程碑。

**性格层**（`persona_shift`）：一次推动一根轴最多 ±0.05，但门槛很硬：

- 两次之间至少隔 **7 天**，90 天内最多 **4 次**；
- `evidence` 必须是**用户真说过的话**，插件在最近 60 条用户消息里逐字核验，找不到就拒绝；
- `pinned` 的轴不动；跨 0.1 刻度写里程碑；
- 没有成长阻力——突变就是一次到位，但代价是稀有。

聊天记录里只存那一小段引文（≥6 字），它跟着 journal 进 git。

## 记忆

记忆不是聊天记录。聊天记录留在会话里；记忆页只写「值得记住的事」——你让它记的，或它整理过的。

记的是谁，分两种：

- `subject: 'self'`（默认）：**我自己的记忆** —— 关于老大、约定、重要经历、我自己的判断；进人格注入块和 PROFILE 的「记忆」段；
- `subject: 'user'`：**对老大的观察** —— 他的习惯、偏好、最近状态（不是他的自我描述）；单独进 `about-user` 注入块，并单独投影成根目录的 `USER.md`，只含这一类，可以单独拷走。旧事件没有 `subject`，一律按 `self` 读，不用迁移。

分三层看：

- **内容**：`page` 事件（标题 / 正文 / 一行摘要 / 标签 / 权重 / 关联页），append-only 进 journal，永远可追溯；另有不写长文的 `observation` 事件（key / 一句话 / 置信度 / 原话证据），同一个 key 再记就覆盖旧值；
- **索引**：每轮只注入几行摘要，不是全文 —— 默认最多 12 行、900 字，按强度挑；
- **关系**：页与页可以用 `links` 互链（path 数组，最多 5 条）；一条被命中时，它的邻居会以半档分数跟着出现（强度低于 `hideBelow` 的不复活）。手写之外，**同标签的页会自动连成邻居**（每页最多 3 个，`memory.autoLinkNeighbors` 可调、`0` 关掉）—— 不写数据、重放时现算，图谱和索引看到的是同一份。整理页会继承被折叠页的链接，孤立页在 PROFILE 里有计数；
- **强度**：渲染时按 `now` 现算，不落盘、不进事件（和心情衰减同一套哲学）—— 权重 1 的页 21 天半衰，被召回一次回一点。

规则：

- `salience: 1` 或 `pinned` 的页每轮都在索引里，**永不折叠**；
- 强度低于 `strongThreshold` 的页，只有在你提到它的标签 / 路径时才被带出来（算一次「弱召回」，同一页 6 小时内不重复记）；
- 召回会走一跳：命中页的 `links` 邻居也算沾边（分数减半），所以「换工作」被提起时，连着的「老大」也会浮出来；
- 强度低于 `hideBelow` 的页退出索引，只能 `persona_recall` 显式翻出来；
- 30 天没被召回、强度又低于 0.4 的页进「折叠候选」：同标签满 3 条，就可以压成一条整理页（`fold` 事件；原页标 `supersededBy`，仍可展开、可再折叠）；
- **索引排不下时自动腾位**：索引满、还有够格的页挤在外面，插件会把同标签里最冷的一组（2–4 条）直接合成 `digest` 页，原页标 `supersededBy`。这一步不调模型、不等提醒，下一次回合结束就做；同一次 30 分钟内不重复（`memory.autoDefrag` 可关）；
- **折叠提醒只是提醒**：到点时注入末尾多一行「记忆整理：标签「X」有 N 条…要整理就调 persona_digest」。要不要压、怎么压，由当前对话里的模型决定。提醒每 30 轮最多一次、一次会话最多 3 次，不接就不再提；
- **真压成摘要另有一条路**：会话安静满 5 分钟后插件自己调一次模型做巩固（见下面「自动巩固」），只挑够旧够弱的页，一天最多 2 次，可以整个关掉；
- 删除是软删（`forget` 事件），原文永远留在 journal 里；
- **观察必须有证据**：`persona_observe` 只收能在最近对话里逐字找到的原话；找不到就拒绝写入 —— 宁可这次空着，也不把猜测写成画像。
- **写记忆是无感的**：插件不会自己写记忆，但注入里常驻一条准则「遇到长期约定、偏好、边界就顺手记，别向对方宣布」——用户看不到任何提示。
- **自动草稿**：你说出「以后 / 我不喜欢 / 别再 / 记住」这类话，插件当场记一条置信度 0.35 的观察，value 和 evidence 都用原话，在「用户模型」卡里可见可删。同样的原话不重复写；这是低置信度草稿，不会把「该不该写成页」的提醒压掉（`memory.autoObservation` 可关）。
- **敏感信息不进库**：自动草稿写之前先过一遍正则（`sk-`、`password:`、`token:`、17 位身份证、私钥头），命中就整条跳过 —— journal 里的东西不会自己消失，宁漏不存。
- **同一个 key 只留当前值**：新的观察覆盖旧值时，旧值进 `history`（最多 5 条），`USER.md` 与卡片显示「旧值」「更新过 N 次」，不会把「不喜欢太长」和「不喜欢长回复」并排堆成两条。
- **可选的轻提醒**：`memory.nudgeEnabled` 打开时，信号出现后下一轮注入会多一行「这句像…要不要记」。护栏是「同类信号一次会话只提一次 + 提醒后冷却 + 最近 24 小时写过就不提」，不按次数硬掐（`memory.nudgeMaxPerSession` 默认 0 = 不限）。偏好 / 习惯这两类看的是「最近写过观察没有」——天天写页不会把观察的提醒压掉。

### 全局记忆与工作区记忆

每条记忆页有一个范围：`global`（跨工作区通用的偏好、约定、长期判断）或 `workspace`（只在某个代码仓库成立的技术细节、命令、项目约定）。**别的仓库的记忆不注入、默认也搜不到**，要跨仓库找得显式调 `persona_recall(scope: "all")`。

- **写入**：`persona_remember` 默认 `scope: "global"`；要记到当前工作区就传 `scope: "workspace"`（没有会话目录上下文会拒绝）。同一 path 重写且不点名范围时沿用原范围；想搬范围就显式传 `scope`。`persona_digest` 只能合并同一范围的页，整理页继承范围；跨范围会拒绝。
- **工作区 id**：跟着 git 的 `origin` 走——`https://` / `ssh://` / `git@host:path` / 带凭据写法先归一成 `host/path` 再哈希，所以同一仓库换了机器、换了克隆路径仍是同一个工作区。没有远端（非 git 仓库 / 没配 origin）回退成「设备 id + 规范化路径」，两台电脑上同路径的两个本地仓库不会串。改动会即时生效，计算有缓存。
- **注入**：每轮提示词里是两块，各自标题、各自预算——「全局·偏好、约定、长期判断」吃 `memory.globalMaxLines` / `memory.globalMaxChars`，默认 6 行 / 600 字；「当前工作区·这个项目的事」吃 `memory.indexMaxLines` / `memory.indexMaxChars`，默认 8 行 / 900 字。哪块排不下就只截哪块。全局块对所有工作区可用。
- **旧数据不用迁移**：升级前的页没有 `scope` 字段，读取时按路径推断——`projects/<名>/…` 和 `worklog/<日期>/<名>` 归旧的 `legacy:<名>` 工作区（当前目录路径里有同名段就能命中），摘要页跟着来源走；认不出、或者来源混了多个范围 / 有全局页的，算全局。之后在旧 path 上重写会沿用旧范围，新写入的页带显式 `scope` / `workspace`。
- **召回与整理**：`persona_recall` 默认 `scope: "auto"`（当前工作区 + 全局）；`scope: "workspace"` / `"global"` 限定一边，`"all"` 全看。折叠候选、自动腾位和自动巩固都按范围分桶，不会把 A 项目和 B 项目的同标签页揉成一条摘要；一次自动巩固只挑一个范围的页，工作区摘要路径带 8 位工作区后缀避免和全局撞名。
- **工作记录**：新写入的工作记录路径是 `worklog/<日期>/<仓库>-<工作区 id 前 8 位>`，带 `scope: "workspace"`；升级当天如果旧格式的当天记录还在，会续写它并顺手升级成显式工作区范围，不另起一条。
- **默认值**：`memory.indexMaxLines` 默认从 12 降到 8、新增 `globalMaxLines` 6 / `globalMaxChars` 600——两块加起来 14 行，比原来单块 12 行多两行，但各管各的，不会让全局偏好挤掉项目记忆。

### 写入门控

「该不该记」由插件先判，不是全交给模型自觉。三类直接拦下：

- **一次性的**：句子里有「今天 / 这次 / 临时」又没有「以后 / 每次 / 约定」——放进去只会迅速过时。
- **猜的**：以「感觉 / 似乎 / 好像」开头、又没抄原话的，等于编。
- **模糊评价或太短**：一句话里没有可复用的信息。

被拦时工具返回「没有记：…」，并说明该怎么写。对方明确说「记住这个」时，模型可以带 `force: true` 强行写。阈值在设置页「写入门控 / 观察最低置信度」，也可以整体关掉（`memory.gateEnabled`）。

### 失效标记

记忆写进去容易，难的是它什么时候**不再成立**。「以后都先跑测试再提交」这种约定，规则一改就成了误导 —— 所以除了忘记，还有一条：**标失效**。

- 模型发现某条已经不成立，调 `persona_invalidate`（要 `path` 和 `why`）；也可以后面给出反驳的原话（`invalidatedBy`）；
- 标了失效的页**不进索引**、强度按 0 算、不会被自动巩固收走，但召回时还能翻到 —— 翻到时正文带「（已失效：原因）」，比查无此页更有用；
- 同 path 重写一遍就等于「重新确认为真」，失效标记会被清掉，不用先解封；
- 健康体检多一项「失效比例」，超过 20% 会提醒：要么在原 path 上重写，要么 `persona_forget`。

这是从 Graphiti 那儿学的：它给每条事实两个时间，`valid_at`（从什么时候成立）和 `invalid_at`（从什么时候不再成立）——**失效是时间点，不是一个分数**。我们只取后半条，没有做它那套双时间查询。

### 依据核对

失效靠模型在对话里发现，可它不可能记得自己写过什么。挂代码位置的那几条，得有人替它盯着。

写入时顺手给一个「依据」（`persona_remember` 的 `basis`）：

```
basis: "src/memory.js#strengthOf"
```

**是路径加符号，不是行号** —— 行号每次改动都漂，存了只会一直误报。只给文件也行。

插件隔一阵（默认一小时）巡一遍，只看三种情况：

- 文件不在了 —— 只标记，**不判死**（换了台机器路径当然不存在）；
- 文件还在但符号找不到 —— 多半改名或挪走；
- 文件在 `basis` 之后被改过。

后两种交给模型复核：给它原记忆 + 那一小段代码，只许回一行 `keep` / `update: 新路径#符号` / `drop: 为什么`。
`update` 会自动换指针，`drop` 会直接标失效 —— 全程不用你动手。

- 复核最多一次一条（`basis.maxReviews`），只写「状态变了」的事件，不写流水；
- 查出来变了但还没复核的，在索引里按六折排序，先让位；
- 关掉用 `basis.enabled: false`。

一句话：**它自己发现过时的办法，是让机器去核对指针，再让它自己读代码下结论。**

## 工作记录

前面几条都靠「模型判断值得记」。但干活时改了什么文件、跑了什么命令，这类过程事实它通常不会特意去记 —— 结果就是聊了一整天，库里还是空的。

工作记录换一条路：**只要真的动了手，就自动留一笔**。

- 采集点是宿主的 `tools/result` 事件（一次工具调用结束），只认真的改动：写文件、跑命令、查网页、派子 agent、排定时任务；读文件、grep、`persona_*` 这类不算；
- 动作先按会话攒在内存里，回合结束（`agent/turn-stopping`）才落盘，写成一条 `worklog-append` 事件：只带本轮新写的 `append` 片段和裁剪参数，重放后成为普通记忆页 `worklog/<YYYY-MM-DD>/<仓库目录名>`，标题 `11-23 · dsh-personality`，标签「工作记录」，权重 3（冷记忆，不抢占索引）；
- 正文是结构化的几行：`- 09:05 改 worklog.js；跑 npm test`。同一天同一个仓库再来一轮，只追加这一轮的新片段，不再把整页重抄进 journal；重放时按全局事件顺序拼接并裁剪（正文默认上限 2400 字，超出保留最近约 1800 字的整行）；
- 旧版 journal 里每轮整页重抄的 `page` 快照仍然按原样重放，不会自动改写历史；
- 一轮里没动过手（只是聊天、只是查记忆），一条都不写；少于 `worklog.minActions` 步也不写；
- 不推断语义、不额外发请求、不花钱 —— 它记的是「做过什么」，不是「为什么做」；
- 你手动删掉的页（`forget`）不会被后面的动作复活；
- 关掉用 `worklog.enabled: false`，改门槛用 `worklog.minActions`。

## 情节

工作记录记的是「做过什么」，情节记的是「这一阵在聊什么」。

一条消息单看没有上下文：「跑一下测试」「又是这个错」连起来才知道那是在调什么。所以连续的一段对话会被归纳成一段情节（L1 层）：

- 切段不调模型、不发请求，只看三件事：相邻两条消息隔了多久（默认 20 分钟）、话题词重叠够不够（低于 12% 就当换话题）、一段是不是已经攒到 40 条；
- 只存摘要：标题（首条用户消息）、关键词、消息 id、段起止时间、当时的心情快照。全文一条不动地留在 `message` 事件里，情节靠 `messageIds` 指回去；
- 少于 2 条的碎段直接丢掉，不占地方；
- 落成 `episode` 事件，重放后进 `state.episodes`；`PROFILE.md` 的「记录」段会写一共几段；
- 回合结束（`agent/turn-stopping`）时顺手检查一遍：这一段已经空闲超过阈值就封口，不用等下一条消息来触发。

情节存下来之后有两处消费：

- **上次聊到**：这句用户消息和某段旧情节的关键词重叠够多时，注入里多一行「【上次】「情节层怎么切段」（2 天前，当时聊了 3 轮）」。不发请求、不加向量，纯词汇比对；
- **未闭环**：段标题里带问号、待定、回头再这些字眼，而之后没有同样话题的段接上，就算一件事没收尾。每 `memory.loopEveryTurns` 轮（默认 20）最多提一次，同一段只提一次，文案是「上次有件事没接上：「…」（52 分钟前）」。

整理、巩固还是没用上这一层，等 L2 语义层和空闲重放做出来才接。开关是 `episode.enabled`，间隔是 `episode.gapMinutes`。

## 自动巩固

记忆越存越多，真正常用的就那几条。衰减把旧的压到阈值以下，它们退出索引——还在，但不再占注入的位置。要真的「变短」，得有人把十来条旧记忆压成一条。

这件事不用等人开口，插件自己在安静时做：

- 一个会话安静满 `distill.idleMinutes`（默认 5 分钟）后跑一次，不打断对话、不阻塞回复；
- 候选只挑**放够久、够弱**的：超过 7 天没动过、强度低于 0.5、不是固定记忆、不是摘要页；一次最多 10 条；
- 用宿主当前的默认模型（`ctx.llm.stream` + `agentDefaultModel`）生成 3–6 行摘要，只留还成立的事实、结论、偏好、约定、边界，不要过程和寒暄；
- 落成一条 `fold` 事件：摘要页进索引，原页标 `supersededBy` 不再单独出现——和 `persona_digest` 手工整理是同一种落法，重放、`persona_forget`、图谱都不用改；
- 护栏：一天最多 2 次（计数写 `runtime/distill.json`）、单次 60 秒超时、失败什么都不写、设置页可以整个关掉。

这会花模型额度：一次请求、几百 token。不想让它自己跑，把 `distill.enabled` 关掉，改用 `persona_digest` 手点。

## 对话检索

记忆页是「整理过的」，检索是「原话」：每条消息都会被记一条 `message` 事件（`role / text / session`，截 2000 字），journal 里留着，`state/state.json` 不存。

- **默认不是向量**：本地跑模型太重，所以先做一个中文二元组倒排索引 + BM25 打分，零依赖、可重建、结果确定；想要语义召回，见下面的「向量检索（可选）」；
- 内存索引随消息追加而增量更新，日志被替换后重新构建，不额外落文件；
- 检索排除当前消息，按项目和会话限定范围。追问可继承本会话主题，没有值得补充的片段时不显示「【相关】」；
- 同义词会漏（「太长」未必能召回「啰嗦」），这是字面检索的代价；需要语义召回就开可选向量检索；
- 敏感内容（`sk-`、password、token、身份证、私钥头）不落库，只存 `[已过滤：含密钥或隐私信息]`；
- 不想继续记录对话原文，关闭 `journal.recordMessages`。仅关闭 `memory.recallEnabled` 会停止历史对话召回，不会停止记录或删除旧消息。

### 向量检索（可选，默认关）

字面检索抓不住「啰嗦 → 太长」这种同义词。想要语义召回，可以接一个 OpenAI 兼容的 embedding 服务：

1. 设置页「记忆」组里打开「向量检索」，填 `baseUrl`（如 `https://api.siliconflow.cn/v1` 或本机 `http://127.0.0.1:11434/v1`）和 `model`（如 `BAAI/bge-m3`）；
2. 如果服务需要密钥，建议用环境变量 `DSH_PERSONALITY_EMBED_KEY`，不要把密钥提交到 Git；
3. 重启 DSH。之后新消息会异步补向量，存 `<dataDir>/index/vectors.json`（旁路文件，删了会自动重建）。

- 检索时字面 BM25 和向量结果用 RRF 融合，各取所长；接口失败、超时、没算好，都静默退回纯字面，不挡对话；
- 查询向量与历史消息同步分开处理。后台先选最近 3000 条有效消息，只计算缺失或文本变化的向量。同步期间到期的请求合并为一次补跑；默认单次请求超时为 8 秒；
- **隐私**：开启后对话原文（含截断后的片段）会发给这个服务。介意就别开，或用本机 Ollama / llama.cpp 之类；
- 换模型或地址会作废旧向量（按 `id = url|model` 隔离），第一次重建会慢一点。

## 用户模型管理

设置页「用户模型」卡把「关于老大」的东西摊开：观察（key / value / 置信度 / 原话）与被标成 `subject: 'user'` 的记忆页。

- 每条都能删，顶部有「清空观察」（两步确认）；
- 删除不是改文件，而是记一条事件（`observation-drop` / `observation-clear` / `forget`），journal 里留痕，重放能重建；
- 接口：`GET /dsh-personality/user-model` 读，`POST` 传 `{action: 'drop-observation', key}` / `{action: 'clear-observations'}` / `{action: 'forget-page', path}`；
- 同一份内容还会写进根目录的 `USER.md`，可以整份拷走。

### 后台自动整理观察

- 每隔 `userReview.everyTurns`（默认 20）个用户回合，或者对话安静 `userReview.idleMinutes`（默认 10）分钟后，用宿主当前的默认模型从最近 16 条对话里挑 0–3 条「关于你」的观察；
- 只收长期成立的偏好、习惯、沟通方式、边界和作息；模型提出 evidence 后还要逐条核验——必须是最近用户消息里逐字出现过的原话（空白差异不算），助手转述、敏感信息、一次性的事、猜测都会被丢弃；
- 第一次写是低置信度 `0.45`，同一标签换一条不同原话再次被抽到才升到 `0.7`；已经是「较确定」（≥0.5）的观察不再自动改；
- 护栏：每次最多 3 条、每天最多 2 次自动整理（计数写 `runtime/user-review.json`）、单次 60 秒超时、失败什么都不写；`userReview.enabled` 可关，关掉后仍可在「用户模型」卡里点「整理一次」（手动不受每日上限限制，每次同样最多 3 条）；
- 空态提示：当「关于你」这块还没有任何观察和记忆页时，注入的提示会明确要求模型遇到有原话的长期偏好、习惯或边界时调用 `persona_observe` 记一条；
- 设置页「记忆」组新增「用户模型整理」小节（3 项）；接口新增 `POST {action: 'review'}` 立即整理一次。

## 个人技能（skills/）

放在 `<dataDir>/skills/` 里的「说明书」（DSH 叫 skill）不写 journal，也不走 `persona_*` 工具：它归 DSH 原生 skills 服务管，模型通过 `skill` 工具按需加载。

- 两种放法：目录包 `skills/<技能名>/SKILL.md`（可以带自己的参考文件），或扁平 `skills/<技能名>.md`。
- frontmatter 必填 `name`（小写字母、数字、连字符）和 `description`（写清「什么时候用」）；可选 `whenToUse`、`disable-model-invocation: true`（禁止模型自动调用）、`user-invocable: false`（禁止手动 `/技能名`）。
- 首次启动会建 `skills/README.md`（只补不覆盖），里面有一份可照抄的示例；坏文件只警告并跳过，不影响其它技能和插件。
- 改完不用重启：注册成 rank 300 的 provider，监听目录变化后让技能目录缓存失效；平台不支持监听时退化为每次查询重新扫描（返回 `complete: false`，注册表就不缓存）。
- 没有 skills 服务或旧版 DSH 时自动跳过，不影响别的功能。整仓迁移和 `persona_export` 的整包都会带上 `skills/`；技能不参与 `persona_forget` / `persona_digest`，删了就是删了。

## 导出 / 换机

`persona_export` 一次做三件事：

1. 把人格、性格、关系、记忆写成根目录的 `EXPORT.md`（给人看）；
2. 把用户模型单独写成根目录的 `USER.md`（可以只拷这一份）；
3. 打一个整包：`exports/personality-<时间戳>.zip`，里面有 `manifest.json`、`PROFILE.md`、`USER.md`、`state/state.json`、整个 `journal/`、`skills/` 下的技能文件（根上的 `skills/README.md` 脚手架不重复打包），以及 `config/config.json`（只含可移植设置；`dataDir`、`deviceId`、`journal.remote`、`memory.embedding.apiKey` 不随包走）。

换机器时把 zip 解开到新的 `dataDir`（目录结构就是 v2 布局），启动后插件会重放 journal 自己重建状态——`state/state.json` 只是缓存，丢了不心疼；行为设置从 `config/config.json` 恢复，本机的路径 / 设备 id / 远端 / 密钥到新机再填。zip 是手写的（store / deflate 两种方式，零第三方依赖），只留最近 `keep=10` 份，旧的自动清。

## 记忆图谱

设置页里那一张「记忆图谱」，把当前可见的记忆页画成一个 3D 球：

- 节点是页，大小看它连了几条关系；蓝色是人格记忆（`self`），橙色是对老大的观察页（`user`）；
- 同一标签的页按人数分到不同的纬度带（带内再分环），所以「工作」相关的一簇会挨在一起，没标签的页按 subject 归带；每条带在左侧挂名字（朝前的才显示）；
- 连线就是 `links` 互链，没有关系的页就是球面上的孤点；
- 拖动旋转、滚轮 0.55–2.6 倍缩放、点节点看标题 / 路径 / 强度 / 摘要 / 标签；
- 搜索框按标题 / 路径 / 标签过滤，命中的点描橙圈、其余变暗，回车或点结果会把那个点转到正前方（480ms 缓动）；
- 最多画 150 个节点（按强度挑），点「刷新」现算；数据走同源 `GET /dsh-personality/graph`，不落盘、不缓存；
- 零依赖：canvas 手绘，不引第三方图库，也不额外发模型请求。

## 记忆健康

设置页「记忆图谱」下面有一张体检卡，六条检查各占权重：

- 索引预算（15）：每轮注入的那 12 行有没有被塞满、够格的页有没有被挤掉；差一两条在排队是常态，超过 3 条才提醒；
- 页间关系（20）：孤立页占比 ≤ 40%；
- 新鲜度（20）：90 天内更新过的页 ≥ 50%；
- 整理比例（15）：整理页不超过一半；
- 用户模型（20）：观察不超过 40 条，且一半以上置信度 ≥ 0.5；
- 失效比例（15）：标了失效的页不超过 20%，多了就该在原因上重写或清理；

总分 0–100，分「健康 / 还行 / 偏乱 / 该整理了」四档，另列「可以重读或整理」的弱页。分数只提示、不拦操作；数据来自重放状态，每次刷新现算（跟着 `status.health` 一起返回，不额外发请求）。

## 主动开口

对话安静下来、对方又没在等你的时候，它会自己想起一件事，说一句。

- **只在合适的时候**：只挂在 root agent 上（子 agent 是干活的，不插话）；必须 idle、inbox 没有排队的下一步、这个会话里你说过话，而且你是最近说话的那个会话；
- **有节奏**：两次之间随机 40–120 分钟；第一个空闲点只校准节奏、不开口；一次会话最多 2 次；
- **有素材才说**：只从强度 ≥ 0.35 的 `self` 记忆里挑，越久没被想起越优先；同一条 14 天内不再提；挑不出来就不说话——沉默比硬找话更像人；
- **有礼貌**：发之前抢 `$DSH_HOME/proactive-cooldown.json`（`{version:1, speaker, at}`，原子写）；别的主动插件刚说过话，这一轮就让掉；
- **不额外花钱**：消息以 `user` 角色投进当前会话（`source.kind = 'plugin:personality'`），由正在跑的模型自己决定接不接，插件不发额外请求。

关掉：`proactive.enabled: false`，或设置页「主动开口 → 允许主动开口」。

**单个会话 / 工作区的开关**（全局仍开着，只让这一处安静）：

对话输入框左边有一个「● 人格」小按钮，点开分两组：

- **本会话**：开 / 关。只影响当前这个会话；
- **此工作区默认**：开 / 关。对这个目录以后新建的会话都生效。

优先级：全局 `proactive.enabled` > 本会话显式开关 > 此工作区默认 > 默认开。也就是说
全局一关全都不开口；会话里显式点「开」能压过工作区默认关。

命令也行：

```
/personality proactive status          # 看本会话是开还是关、有没有显式覆盖
/personality proactive off             # 本会话别主动开口
/personality proactive on              # 恢复
/personality proactive clear           # 清掉覆盖，回到全局默认
/personality proactive workspace off   # 这个工作区以后默认关
/personality proactive workspace on    # 这个工作区以后默认开
```

覆盖记在 `$DSH_HOME/personality-sessions.json`（`{version:1, sessions:{[会话id]:{…}}, workspaces:{[目录]:{…}}}`）；
会话条目按 `proactive.sessionTtlDays` 过期清理，工作区条目是长期偏好、不参与过期。

## 工具

| 工具 | 用途 |
|---|---|
| `persona_state` | 看一眼当前人格 / 关系 / 心情 / 轮次 / 记忆条数 |
| `persona_seed` | 出生：名字（必填）、性别、它对你的称呼 |
| `persona_pin` | 锁定某根轴（不许再成长） |
| `persona_bond` | 关系台阶：`up` / `down` / `rift` / `repair`（要证据；道歉示好会自动缓和，不用手动调） |
| `persona_shift` | 性格突变：单轴 ±0.05（要证据、有冷却） |
| `persona_reset` | 重置心情 / 性格 / 全部（必须 `confirm: true`） |
| `persona_export` | 导出：根目录的 `EXPORT.md`、`USER.md`，再打一个整包 zip（含 journal，可换机） |
| `persona_remember` | 记一条：标题、正文（可给路径 / 摘要 / 标签 / 权重 / 关联页 `links` / `subject` 选 self 或 user / `scope` 选 global（默认）或 workspace / 依据 `basis`） |
| `persona_observe` | 记一条对老大的观察（key / 一句话 / 原话 `evidence` / 置信度），进用户模型，不进人格记忆 |
| `persona_recall` | 按关键词或路径翻记忆正文（可用 `subject` 只查一边；`scope` 不填 = 当前工作区 + 全局，`all` 跨所有工作区，`global` / `workspace` 限定一边） |
| `persona_recall_debug` | 只读检查历史召回、主题继承、去重和预算裁剪，不返回对话原文 |
| `persona_digest` | 把几条旧记忆压成一条整理页（折叠） |
| `persona_forget` | 软删一条记忆（原文仍留在 journal） |
| `persona_invalidate` | 标一条记忆失效（事实变了 / 早已不成立），原页保留、可再翻到 |

### 验证「继续」是否继承主题

在同一会话里先发一个具体问题，再发「继续」，然后要求模型调用 `persona_recall_debug`，参数用 `{"previous":true}`。这会查「继续」那条消息，而不是查询诊断的这条消息。看“主题继承”和“主题来源”即可判断是否复用了前一个问题，即使没有历史命中也能判断。

- 默认查本会话当前消息。`session_id` 可指定同工作目录的会话；目录未知时仅可查自身。每个会话在内存中保留最近两条用户消息的快照，同一条消息多次生成提示词时只保留最后一次。插件重载或会话缓存淘汰后不可追溯。
- “历史候选”是范围过滤后的消息数。字面和向量命中按各自返回的候选计数，可能重叠；去重数只算补齐展示行数前实际跳过的重复片段。“最终注入”指本插件裁剪后返回的【相关】和【上次】条数，不代表宿主最终发送给模型的内容。

### 追问如何继承主题（0.3.5）

「那接下来怎么做？」「下一步呢？」「当前插件继续下一步」按整句识别为 `continue`，复用本会话、同一工作目录最近的有效主题、向量和去重记录。没有主题时跳过检索。问「怎么验证？」时，本轮会优先考虑原主题的操作步骤，不把这句泛问当成检索词。明确带出新任务的「接下来怎么做蓝牙测试？」仍按 `topic` 独立检索。两种情况都允许零注入。

### 为什么【相关】可能为空

0.3.4 只调整历史对话的自动注入，不删除原始消息，也不改变手动翻记忆的结果。

- 在字面和向量检索前，排除本会话最近两个实质问题之后的助手回答。用这段窗口近似已经看过的上下文，不读取模型的实际上下文；「继续」「好的」不推进窗口。
- 仅按候选片段做启发式判断：优先展示技术结论和决策，跳过纯进度汇报；问操作步骤时保留相应说明。长问题只重合一个普通二元组、又没有强语义匹配时不补位。向量余弦相似度低于 0.65 时不参加融合，字面仍可独立命中。
- `persona_recall_debug` 分别报告检索前排除的近期回答数、未参与融合的弱向量数和排序时过滤的低收益候选数。这些是不同阶段的统计，不能相加作为去重总数。
- **跨渠道**：同轮【相关】已展示的片段，不再用【上次】重复其标题。情节之间也按显示标题去重，忽略相对时间和轮数。只展示过截短标题，不会挡住后续更完整的历史片段。
- **跨轮**：同会话沿用主题时跳过已输出的相同内容，允许新候选补位。每个主题只在内存中保留最多 64 个内容指纹；同轮刷新以最后一次输出为准，被预算裁掉的不计入。明确重问、切换工作目录或插件重载后重新计算。诊断的“跨轮过滤”“跨渠道过滤”“情节去重”按跳过的候选计数，不是被预算裁掉的条数。

## git 同步（只走 git）

每台设备只写 `journal/<自己的 deviceId>/`，所以两台机器的改动在 git 里永不重叠，`pull --rebase` 是纯追加。

插件里的规矩：

- **不交互**：`GIT_TERMINAL_PROMPT=0`、`GIT_ASKPASS=echo`、ssh `BatchMode=yes` —— 缺凭据就失败，不会卡住。
- **离线可写**：commit 先落本地，push 失败只 warn + 退避，不影响对话。
- **绝不强推**：`pull --rebase` 失败就 `rebase --abort`，保留本地，只记日志。
- **强制 LF**：`.gitattributes` 写 `* text=auto eol=lf`，`core.autocrlf=false` —— 跨 Windows/macOS 不会整文件冲突。

同步 = 两台机器各自 `git push` / `git pull`，或

```bash
cd ~/.personality && git remote add origin git@github.com:you/personality-data.git && git push -u origin main
```

然后把 `journal.push` 打开，插件就会在提交后顺手尝试 push。

## 路线图

- 待评估：定期回顾、`grow` 工具、里程碑回顾、跨端合并后的冲突体检与多设备体验优化。

## 更新记录

### 未发布 — 设置入口搬到左侧插件栏

- **入口迁移**：不再注册 `settings.section` 和插件详情页的 `plugins.bundle.config` / `plugins.row.config`；改由 `sidebar.panellist` + `main`（key `personality`）在 DSH 主界面左侧「插件」正下方挂一个独立的「人格记忆」入口。DSH「设置」和「插件」详情页里都不再出现人格入口；配置项、接口、保存规则都不变。
- **改名与配色**：入口从「人格设置」改名为「人格记忆」；设置页换成跟随 DSH 明暗主题的蓝紫毛玻璃配色，心情条按三条轴分色，并修正深色主题下主按钮 / 激活项的对比度。

### 未发布 — 记忆分工作区与全局

- **两种范围**：记忆页分 `global`（跨工作区）和 `workspace`（只在某个仓库成立）。`persona_remember` 默认写全局，传 `scope: "workspace"` 记到当前工作区；`persona_recall` 默认只搜当前工作区 + 全局，`scope: "all"` 才跨仓库找。工作区 id 由 git `origin` 归一化后哈希（同一仓库不同路径 / https 或 ssh 同一 id），无远端时退回设备 id + 路径。
- **注入与检索隔离**：每轮提示词是两块、各自标题和预算——新增 `memory.globalMaxLines`（默认 6）/ `memory.globalMaxChars`（默认 600），`memory.indexMaxLines` 默认 12 → 8、`memory.indexMaxChars` 900 留给当前工作区。别的工作区的记忆不注入。旧页不用迁移：读取时按 `projects/<名>` / `worklog/<日期>/<名>` / 摘要来源推断，认不出或混范围的算全局。
- **巩固按范围分桶**：折叠候选、自动腾位、自动巩固都按范围分开，不跨范围合并；`persona_digest` 拒绝混合范围的 path，整理页继承范围，工作区摘要路径带 8 位工作区后缀。工作记录路径带工作区后缀，升级当天续写旧格式记录并升级其范围。健康体检的索引计数按全局 / 工作区两块展示。

### 未发布 — 用户模型自动整理

- **后台整理观察**：每 `userReview.everyTurns`（默认 20）轮或安静 `userReview.idleMinutes`（默认 10）分钟后，用宿主当前默认模型从最近对话里抽取最多 3 条有用户原话的观察；evidence 逐字核验，第一次写 0.45，同一 key 换原话再支持才升 0.7，已经较确定的观察不再自动改；每天最多 2 次自动整理，计数写 `runtime/user-review.json`；失败什么都不写。
- **手动入口与空态提示**：设置页「用户模型」卡新增「整理一次」按钮（`POST /dsh-personality/user-model {action:'review'}`）；用户模型块为空时，注入提示会明确要求模型遇到有原话的长期偏好/习惯/边界时调用 `persona_observe`。新增配置 `userReview.enabled` / `userReview.everyTurns` / `userReview.idleMinutes`（设置页「记忆」组、README 配置表同步）。

### 未发布 — 关系自动成长

- **关系会自动走近**：达到关系门槛（默认 20 轮 + 2 天，且无未解疙瘩）时，启动和每条消息处理后自动写一条 `up` 事件，不用再特意调 `persona_bond`；`bond.autoGrow` 可关，`bond.minTurnsPerLevel` / `bond.minDaysPerLevel` 可调。设置页「人格与心情」组新增「关系」小节（3 项）。
- **修掉一个计时 bug**：以前 `mend` / `repair` 顺手重置了 `since` / `turnsAt`，一次道歉就能让关系计时重新开始；现在只有真正成级变化（`up` / `down`）才重置计时。

### 未发布 — 自定义存储仓库与个人技能

- **存储仓库**：设置页「日记与同步」新增「存储仓库」（`dataDir`，设置项 60 个）。支持 `~`、`$VAR`、`${VAR}`、`%VAR%`，空白回退默认 `~/.personality`。保存时校验路径并创建目录，指向文件或无法创建时直接拒绝；保存后重启 DSH 生效。换目录不会自动搬旧数据。
- **仓库自描述**：启动时在数据目录生成 `README.md`，写清 journal 是唯一真源、哪些是派生投影、怎么迁移，并带一份「怎么记、怎么忆、怎么忘」的维护协议（学自参考仓的 `MEMORY.md`）；只在文件不存在时写，不覆盖用户改过的版本。
- **个人技能**：新增 `<dataDir>/skills/`（目录包 `SKILL.md` 或扁平 `.md`），启动后接入 DSH 原生 skills 服务，模型用 `skill` 工具按需加载。支持 frontmatter 校验、坏文件跳过、目录变化使目录缓存失效（不能监听时退化为每次重扫）；首次生成 `skills/README.md`，不覆盖；`persona_export` 整包也会带上技能文件。没有 skills 服务时自动跳过。
- **配置分层**：可移植设置搬进仓库 `config/config.json`，本机 `$DSH_HOME/personality.json` 只留 `dataDir` / `dshHome` / `deviceId` / `journal.remote` / `memory.embedding.apiKey` 5 个键。设置页保存自动拆分；同次改 `dataDir` 时可移植键写进新目录；旧配置启动时一次性迁移（仓库已有值优先，坏文件跳过不丢）。导出 zip 带可移植 `config/config.json`，不带本机路径、设备 id、远端地址或密钥。写入后 cfg 就地重载，下一轮生效（`dataDir`、`deviceId`、`journal.git` 仍要重启）。
- **多设备汇总**：加载时扫描所有 `journal/<deviceId>/*.jsonl`，按事件 id 去重、按 `(at, id)` 全局排序后重放，得到同一份人格 / 心情 / 关系 / 记忆页 / 观察 / 召回 / 折叠 / 遗忘 / 情节摘要 / 里程碑。`state/state.json` 缓存戳覆盖全部设备，任一台有新事件或 pull 到新提交就整份重放。对话原文只在 journal 供检索，工作记录仍是普通记忆页。新增 `test/config-routing.test.js`、`test/multi-device.test.js`（全套 298 个测试）。
- **文档**：修正「数据在哪」的目录树（`state/state.json` 与根目录 md 都在 dataDir 下，不在 `$DSH_HOME/personality`），新增 [docs/storage.md](docs/storage.md) 记录分层与参考仓取舍。

### v0.4.0 — 2026-12-16

- **设置页**：九组整合为五组，保留 59 个配置项。修复窄屏搜索导航、数字单位、空值误存和保存状态提示；重开设置页仍能看到待重启项。
- **向量同步**：先筛选缓存窗口再计算，避免反复请求已淘汰的消息。同步期间到期的请求在本轮成功或失败后合并补跑，卸载后不补跑。
- **记忆**：项目摘要归类时忽略无法识别项目的来源。提示词、统计与用户模型统一以置信度 `≥ 0.5` 为较确定；已有状态缺值按不确定处理，事件重放默认值仍为 `0.6`。
- **维护**：主入口按职责拆分为 `src/wire/` 下的 13 个模块。从 v0.3.6 升级无需迁移配置或日记，更新后重启 DSH。

### v0.3.2–v0.3.6 — 召回改进回顾

- 排除当前消息，隔离会话检索上下文，按项目筛选记忆。对话索引增量更新，迟到的旧查询向量不会覆盖新结果。
- 支持自然追问继承主题、过滤低收益片段、跨渠道与跨轮去重，新增只读诊断 `persona_recall_debug`。情节按项目隔离，证据和依据按会话绑定。

### v0.3.0 — 2026-12-14

- **改名**：`dsh-leinao` → `dsh-personality`，显示名统一为「人格」；包名、设置接口、复核命令、日志前缀、配置与数据目录一起换。
- 配置 `$DSH_HOME/leinao.json` → `$DSH_HOME/personality.json`；数据 `~/.leinao` → `~/.personality`；会话开关 `leinao-sessions.json` → `personality-sessions.json`；设备目录 `$DSH_HOME/leinao/` → `$DSH_HOME/personality/`。
- 环境变量 `DSH_LEINAO_CONFIG` / `DSH_LEINAO_DIR` → `DSH_PERSONALITY_CONFIG` / `DSH_PERSONALITY_DIR`。
- 升级时把这些旧路径手动改到新名字（或复制一份）即可，journal 格式没变，历史不用迁移。

### v0.2.4 — 2026-12-14

- 修复：工作记录一直不落盘。根因是 `tools/result` 按 agent 作用域分发，插件却挂在根上下文上，一条都收不到；加上 `agents.roots()` 在宿主里并不存在，回合收口整段没装。现在按会话挂订阅，插件热加载时也会补挂已有会话。
- 观察更主动：说出偏好/习惯/约定/边界时当场记一条 0.35 的草稿，不再要求同类话十分钟内说两次；低置信度草稿不会压掉「该写成页」的提醒。
- 索引排不下时自动腾位：同标签冷页合成 `digest`（`memory.autoDefrag`，不调模型）；自动巩固的安静阈值 10 → 5 分钟、候选放宽到 7 天。
- 设置页顶部状态条显示心情数值（愉悦 / 精力 / 紧绷 + 档位），刷新即可，不用重启。

### v0.2.3 — 2026-12-01

- **索引健康判定放宽**：排队不超过 3 条不再报警（索引本来就比页少，差一两条是常态）；「索引 12/12 行，1 条在排队」从红变绿。
- **观察提醒**：新增「习惯」信号（我平时 / 每次都 / 总是 / 太长了），偏好与习惯两类提醒改成 `persona_observe`。
- 修复：偏好类提醒原来被「最近 24 小时写过页」永久压掉，现在只看最近写过观察。


### v0.2.2 — 2026-12-01

- **依据核对**（新）：`persona_remember` 可给 `basis`（`路径#符号`，不存行号）；插件定时核对文件在不在、符号还在不在、改没改过，变了就调模型判 `keep` / `update` / `drop`，自动换指针或标失效。
- 配置 `basis.enabled` / `basis.checkMinutes` / `basis.maxReviews`。

### v0.2.1 — 2026-12-01

- **失效标记**（新）：`persona_invalidate` 标一条记忆不再成立；失效页不进索引、强度归零，召回时带原因还能翻到；同 path 重写即复活。
- 健康体检加第 6 项「失效比例」（权重 15），六项重新配平仍满分 100。

### v0.2.0 — 2026-12-01

- **写入门控**（新）：`persona_remember` / `persona_observe` 写入前先判——一次性的事、猜的、模糊评价拦下，模型可用 `force` 强记；配置 `memory.gateEnabled` / `memory.gateMinConfidence`。
- 注入的「怎么记」准则改成门控口径（只记长期成立的事）。
- 调研结论落在 `docs/memory-survey.md`（mem0 / Graphiti / Letta / LangMem 四家源码对照）。

### v0.1.10 — 2026-12-01

- 注入预算放宽：`prompt.maxChars` 1200 → 1600、`memory.indexMaxLines` 8 → 12、`memory.indexMaxChars` 560 → 900。实测整块注入约 1180 字符，改完 13 条记忆能全部带进目录。

### v0.1.9 — 2026-12-01

- 配置项三处对齐：补上设置页缺的「向量维度」「向量超时」「刚写完就不提」三项；`distill.minCandidates`、`distill.maxPerRun`、`distill.minAgeDays`、`distill.maxStrength` 归为内部参数，只留在配置文件里，不再出现在 README 配置表和设置页。
- 新增 `test/settings-sync.test.js`：白名单、设置页、README 配置表三处必须一致，漂移就挂。

### v0.1.8 — 2026-12-01

- 索引预算从 5 行 / 400 字放到 8 行 / 560 字：记忆页变多之后每轮都有够格的被挤掉，健康面板一直标红。
- 页间关系加了自动连边：同标签的页自动互为邻居（每页最多 3 个，`memory.autoLinkNeighbors`），不再依赖记的时候手写 `links`；孤立页从 40% 降下来，图谱直接连上。

### v0.1.7 — 2026-12-01

- 自动巩固：会话安静满 10 分钟，用宿主当前默认模型把十几条旧记忆压成一条摘要，落成 `fold` 事件（原页 `supersededBy`）；一天最多 2 次、失败不写、可关。

### v0.1.6 — 2026-12-01

- 注入预算改成按段落优先级裁剪：超字数时先丢提醒（写记忆、未闭环、整理建议），再丢「上次聊到」，再丢记忆目录和召回，再一条条丢说话方式；「不确定就说不确定」这两条底线只在极端情况下才被截。不再由调用方在外面算剩多少字。

### v0.1.5 — 2026-12-01

- 情节层接上消费端：这句话和旧情节关键词重叠够多时，注入里多一行「【上次】…」；标题带问号/待定/回头再，且之后没被同样话题的段接上的，算一件没接上的事，按轮数节流提醒一次。
- 新增 `memory.loopEveryTurns`（默认 20，0 表示不提，设置页在「整理旧记忆 › 高级」里）。
- 修一个会让情节永远封不出来的 bug：助手回复被当成换话题，一问一答被切成两段各 1 条，全被丢掉。

### v0.1.4 — 2026-12-01

- 新增情节层（`src/episode.js`）：把连续对话按间隔和话题切成「一段事」，只存摘要（标题、关键词、消息 id、当时的心情快照），全文仍留在 `message` 事件里。落成 `episode` 事件，重放进 `state.episodes`；回合结束时顺手封掉已空闲的段。切段不调模型。
- 配置新增 `episode.enabled` / `episode.gapMinutes`；设置页「日记与同步」组里可以关掉或调间隔；PROFILE 的「记录」段显示段数。

### v0.1.3 — 2026-11-23

- 包名从 `dsh-plugin-personality` 改成 `dsh-personality`（DSH 不要求 `dsh-plugin-` 前缀；列表里显示的就是包名，短一点更清楚）。客户端模块名、`cordis.patch.yml` 的 insert name 同步改；profile 里的依赖键与链接要跟着改，改完重启 DSH。

### v0.1.2 — 2026-11-23

- 新增工作记录（`src/worklog.js`）：从宿主的 `tools/result` 采集真实的动手动作，回合结束落成 `worklog/<日期>/<仓库>` 一条 page；只记结构化事实，不推断、不额外请求；`forget` 过的页不再复活。
- 修掉设置页里「索引最多 3 行 / 300 字」的过期文案（实际默认 5 行 / 400 字）。

### v0.1.1 — 2026-11-20

修一个静默故障：插件用 `link:` 安装时，`import('@deepseek-ai/dsh-tools')` 会按仓库真实路径解析而失败，原来的异步注册把这个失败吞掉了——注入照常、心情照常，但 `persona_*` 工具一个都没注册，模型根本写不了记忆。

现在顶层尝试拿宿主的 `defineTool`，拿不到就用本地等价实现（`src/define-tool.js`，编译简写参数表 + 执行前校验），工具注册改为同步执行，不再有静默分支。

### v0.1.0 — 2026-11-05

首个版本，一次性包含全部实现：

- **内核**：append-only journal + 纯函数 replay；`state/state.json` 只是缓存，真源是 `journal/`。
- **性格**：六轴（温度 / 主动 / 严谨 / 活泼 / 直接 / 依恋）+ 成长护栏 + 稀有突变 `persona_shift`（7 天冷却、90 天最多 4 次、证据逐字核验）。
- **心情**：愉悦 / 精力 / 紧绷三维，默认 6 小时半衰，启发式情绪标签，六档语气注入。
- **关系**：`生疏 → 熟络 → 亲近 → 信任` 四级台阶；升级要 30 轮 + 3 天且无未解疙瘩，退级掉一级并留疙瘩；道歉 / 示好会把它一点点浇凉（`mend`）。
- **记忆**：`page` / `recall` / `fold` / `forget` / `observation` 事件，索引每轮 ≤3 行 / 300 字，召回取全文，整理只提醒、由对话里的模型决定怎么压，软删保留原文；`subject` 把人格记忆和用户模型分开，后者单独投影成根目录的 `USER.md`。
- **设置页**：DSH 设置里的「人格 · 人格」卡片，七组可折叠配置、白名单校验、保存后热重载、需重启项有标记。
- **主动开口**：空闲时从旧记忆里挑一条主动说一句；有节奏、有上限、有跨插件冷却，挑不出合适的就沉默。
- **本地 git**：不交互、离线可写、`pull --rebase` 失败只退避不强推；commit / push 各自防抖。

## 开发

```bash
npm test          # = node --experimental-test-isolation=none --test test/*.test.js
```

`--experimental-test-isolation=none` 是为了在禁止 spawn 子进程的环境（DSH 沙箱）里也能跑；
git 相关用例探测不到 git 时自动 skip，不会假绿 —— 真机（DSH 宿主进程）里会真跑。

代码地图：

```
index.js         插件入口：加载配置并装配各模块
src/wire/        启动、状态、持久化、对话、召回、提示词、工具和设置接口等接线模块
src/journal.js   append-only 事件流（按设备分目录）
src/paths.js     存储路径展开（~、$VAR、${VAR}、%VAR%）
src/scaffold.js  仓库自述 README + skills/ 脚手架（只补缺失，不覆盖）
src/skills.js    个人技能：frontmatter 解析 / 扫描 / DSH skills provider / 注册
src/replay.js    事件 → state（唯一的状态计算逻辑，纯函数）
src/traits.js    六轴 + 成长护栏
src/mood.js      心情基线 / 衰减 / 档位
src/appraisal.js 一句话 → 情绪信号（启发式）
src/memory.js    记忆：强度 / 索引 / 折叠候选 / 检索
src/settings.js  设置接口后端：白名单 / 校验 / 原子写 / 同源接口
src/store.js     重放缓存 + 原子写
src/prompt.js    注入块
src/render.js    PROFILE.md / USER.md（人读投影）
src/layout.js    v2 存储布局路径表
src/migrateLayout.js  v1 → v2 一次性目录迁移
src/tools.js     十一个工具
src/git.js       不交互的 git
client/client.js 设置 UI（左侧「插件」正下方的「人格记忆」；模块加载器直接加载，不打包）
```

设计红线（改代码前先读）：

1. **不写 state 到真源** —— 所有写操作都是 append 事件，`state/state.json` 只是缓存。
2. **不交互 git** —— 失败只记日志 + 退避。
3. **心情不碰性格** —— `appraise` 只产出 `affect`；成长必须有证据且限速。
4. **语气不碰事实** —— 注入块里"不确定就说不确定"永远优先。

## License

MIT
