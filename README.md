# dsh-personality（人格）

人格：从名字开始，慢慢长成自己的插件。**性格是慢变量，心情是快变量，语气是它们的投影。**

它不替你记流水账：只记你明说值得记的，和它自己整理过的；剩下的就是让"我"随长期相处慢慢变成一个有脾气、有状态的家伙：
初始只有名字 / 性别 / 它对你的称呼，其余全靠你们聊出来。

当前版本 **v0.3.0**：事件溯源内核 + 首次引导 + 启发式心情 + 注入 + 关系台阶 / 性格突变 + 疙瘩自动缓和（mend）+ 记忆页（索引注入 / 召回 / 折叠 / 软删 / 互链）+ 全量对话记录与字面检索 + 情节层（连续对话归纳成段）+ 用户模型（`subject`、带原话证据的观察、独立的 `view/USER.md`、可管理列表）+ 主动开口（跨插件礼貌锁、会话/工作区两级开关、`/personality` 命令）+ 工作记录（动过手就自动留一笔）+ 记忆图谱与记忆健康 + 本地 git + 设置页（两栏 / 搜索 / 锚点 / 心情数值）。

---

## 它做什么

- 每次你说话，它给这轮对话打个"情绪标签"（表扬、责备、着急、玩笑、深夜、很长的输入…），写成一条 `affect` 事件。
- 所有事件追加到 journal（append-only），状态是**重放**出来的，不是直接改的 —— 所以历史永远查得清、改得回。
- 重放结果投影成两块：
  - 给模型看的注入块（人格 + 心情 + 这一档怎么说话 + 记忆索引 + 关于老大的观察）；
  - 给你看的 `view/PROFILE.md`（人话版，随时翻）和 `view/USER.md`（用户模型，可以单独拿走）。
- 记忆也是事件（`page`）：只记值得记的事，索引每轮带几行，剩下的靠召回和折叠（见「记忆」）。
- 连续对话会归纳成「一段事」（`episode`，见「情节」）：只存摘要，全文仍在 `message` 事件里。
- 心情有 6 小时半衰期，会自己回到基线；性格只能靠"证据"慢慢长，且限速；重大事件走关系台阶与稀有突变，疙瘩会随道歉 / 示好一点点凉（见「关系与突变」）。

## 它不做什么

- 不记聊天流水：记忆页只在你明确要它记（`persona_remember`）或整理旧页（`persona_digest`）时写；也没有向量检索，靠标签 / 路径 / 关键词和页间互链。
- 不自动改性格（`growth` 事件的写入通道还没开；突变 `shift` 只能由模型显式调工具，且 7 天冷却）。
- 不偷偷调模型：整理只提醒，要不要压、怎么压由当前对话决定（见「记忆」）。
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
~/.personality/                         ← 数据仓库（可以 git 同步、可以备份）
  journal/
    <deviceId>/
      2026-11.jsonl               ← 唯一真源：事件流，每台设备只写自己目录
  .gitattributes / .gitignore     ← 自动创建

$DSH_HOME/personality/                 ← 派生 / 本机私有不入库
  device.json                     ← 本机 id
  state.json                      ← 重放缓存（journal 变了自动重建）
  view/PROFILE.md                 ← 人话版状态
  view/USER.md                    ← 用户模型：只收 subject=user 的观察，可单独拷走
```

`state.json` 和 `view/` 都在 `.gitignore` 里 —— 它们是投影，冲突了重放一遍就好，不进仓库就不会有冲突。

事件长这样（一行一条）：

```json
{"id":"laptop-a1b2-20261104T113543123-001-9f3e","at":"2026-11-04T11:35:43+08:00","kind":"affect","signal":{"v":0.3,"e":0.1,"t":-0.1},"why":["praise"],"role":"user"}
```

`kind`：`seed` / `affect` / `bond` / `shift` / `growth` / `page` / `recall` / `fold` / `forget` / `pin` / `reset` / `milestone` / `message` / `episode` / `observation`。

> id 里带毫秒和进程内序号：同一秒内连写两条也不会被重放成乱序。

## 配置

放 `$DSH_HOME/personality.json`（默认 `~/.dsh/personality.json`），只写你想改的键，其余用默认值：

```json
{
  "dataDir": "~/.personality",
  "journal": { "git": true, "push": false, "remote": "" },
  "mood": { "debounceMs": 2000, "halfLifeHours": 6 },
  "memory": { "indexMaxLines": 12, "foldEveryTurns": 30 }
}
```

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉后插件完全不介入 |
| `dataDir` | `~/.personality` | 数据目录（git 仓库根） |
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
| `prompt.maxChars` | `1600` | 注入块长度上限（超了按段落优先级丢，最后才硬截） |
| `prompt.userMaxChars` | `400` | 用户模型块上限；设 0 等于关掉这一块 |
| `memory.halfLifeDays` | `21` | 记忆强度半衰期 |
| `memory.indexMaxLines` | `12` | 每轮注入最多几行记忆摘要 |
| `memory.indexMaxChars` | `900` | 记忆注入块字数上限 |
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

环境变量：`DSH_PERSONALITY_DIR`（换数据目录）、`DSH_PERSONALITY_CONFIG`（换配置文件路径）。

边界情况按"宁可少做"处理：被 `enabled: false` 关掉时不注册任何东西；目录写不进去就一直 warn，不会让一轮对话失败。

## 设置页

DSH 设置里会多一张「人格」卡片（`client/client.js`，由宿主模块加载器直接加载，不打包）：

- 九组：基本 / 主动开口 / 记忆索引 / 整理旧记忆 / 写记忆提醒 / 对话检索 / 注入 / 心情 / 日记与同步；顶部一条运行状态（阶段、轮次、记忆条数、心情数值、数据目录、配置文件），下面「记忆图谱」与「记忆健康」两张卡片。
- 宽屏是顶部横向目录（带未保存计数），一次只显示当前组；窄屏自动退回单栏手风琴；
- 「基本」组里的「默认称呼」就是 `userName`：出生时它问到的称呼优先，这里只是兜底；
- 顶部有搜索框（按标签 / 键名 / 说明过滤，命中项自动展开）与「高级」开关：阈值、半衰期、节流这类内部参数默认收起，搜索时仍能找到；窄屏另有一排分组锚点；
- 图谱与健康默认折叠成一行摘要（页数 / 关系数 / 健康分），点开才展开；
- 只写你改过的键：保存时把 diff 发给宿主，宿主合并进 `$DSH_HOME/personality.json`，**不会把默认值钉死**。
- 保存后立刻热重载，多数项下一轮生效；`enabled` / `dataDir` / `deviceId` / `journal.git` / `memory.recallEnabled` / `memory.embedding.*` 标了「重启」，要等下次 DSH 启动。
- 后端是 `src/settings.js` 注册的同源接口 `GET/PUT /dsh-personality/config`：白名单、类型/范围校验、原子写（tmp + rename），只接受本机回环来源；数值超范围会被夹到区间里。
- 设置页里的行与 `src/settings.js` 的 `EDITABLE` 一一对应，新增配置项要两边一起加（`test/settings.test.js` 会盯着白名单）。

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

- 升一级：距上次关系变化 ≥30 轮 **且** ≥3 天，之间有未解的疙瘩就不能升；
- 退一级 = 掉一级 **并**留一道疙瘩；也可以只留疙瘩不掉级（`rift`）；
- 疙瘩分轻重（热度 0–1），**随对话一点点凉**（`mend` 事件）：老大道歉一句话浇 0.3、示好/给台阶浇 0.2、我道歉浇 0.15；浇空了才算解开，解开会写一条里程碑；
- 也可以一次性"把话说开了"（`repair`，仍需证据）；
- 但没人理它，它**不会自己好**——没有按时间自动消退，晾着就一直在；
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
- `subject: 'user'`：**对老大的观察** —— 他的习惯、偏好、最近状态（不是他的自我描述）；单独进 `about-user` 注入块，并单独投影成 `view/USER.md`，只含这一类，可以单独拷走。旧事件没有 `subject`，一律按 `self` 读，不用迁移。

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
- 动作先按会话攒在内存里，回合结束（`agent/turn-stopping`）才落盘，落成一条 page：`worklog/<YYYY-MM-DD>/<仓库目录名>`，标题 `11-23 · dsh-personality`，标签「工作记录」，权重 3（冷记忆，不抢占索引）；
- 正文是结构化的几行：`- 09:05 改 worklog.js；跑 npm test`。同一天同一个仓库再来一轮，就往后追加，不会一天散成几十条；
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
- 落成 `episode` 事件，重放后进 `state.episodes`；`view/PROFILE.md` 的「记录」段会写一共几段；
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
- 护栏：一天最多 2 次（计数写 `distill.json`）、单次 60 秒超时、失败什么都不写、设置页可以整个关掉。

这会花模型额度：一次请求、几百 token。不想让它自己跑，把 `distill.enabled` 关掉，改用 `persona_digest` 手点。

## 对话检索

记忆页是「整理过的」，检索是「原话」：每条消息都会被记一条 `message` 事件（`role / text / session`，截 2000 字），journal 里留着，`state.json` 不存。

- **默认不是向量**：本地跑模型太重，所以先做一个中文二元组倒排索引 + BM25 打分，零依赖、可重建、结果确定；想要语义召回，见下面的「向量检索（可选）」；
- 索引在内存里，按 journal 指纹缓存：换机器、`git pull` 之后从 journal 自己重建，不额外落文件；
- 每轮拿你刚说的话去查，命中就在人格块后面加 1–2 行「【相关】你这句话，以前的对话里提过：…」，每条截 100 字；
- 同义词会漏（「太长」未必能召回「啰嗦」），这是字面检索的代价；需要语义召回就开可选向量检索；
- 敏感内容（`sk-`、password、token、身份证、私钥头）不落库，只存 `[已过滤：含密钥或隐私信息]`；
- 代价是 journal 变大：一天 100 轮大约 100KB，而且会进 git 提交。嫌大可关 `journal.recordMessages` 或 `memory.recallEnabled`。

### 向量检索（可选，默认关）

字面检索抓不住「啰嗦 → 太长」这种同义词。想要语义召回，可以接一个 OpenAI 兼容的 embedding 服务：

1. 设置页「记忆」组里打开「向量检索」，填 `baseUrl`（如 `https://api.siliconflow.cn/v1` 或本机 `http://127.0.0.1:11434/v1`）和 `model`（如 `BAAI/bge-m3`）；
2. 密钥只从环境变量读：`DSH_PERSONALITY_EMBED_KEY`（不写进设置文件、不进 git）；
3. 重启 DSH。之后新消息会异步补向量，存 `<dataDir>/index/vectors.json`（旁路文件，删了会自动重建）。

- 检索时字面 BM25 和向量结果用 RRF 融合，各取所长；接口失败、超时、没算好，都静默退回纯字面，不挡对话；
- 每轮只在你说话时给当前这句话算一次向量（8 秒超时），不会把整段历史重算；
- **隐私**：开启后对话原文（含截断后的片段）会发给这个服务。介意就别开，或用本机 Ollama / llama.cpp 之类；
- 换模型或地址会作废旧向量（按 `id = url|model` 隔离），第一次重建会慢一点。

## 用户模型管理

设置页「用户模型」卡把「关于老大」的东西摊开：观察（key / value / 置信度 / 原话）与被标成 `subject: 'user'` 的记忆页。

- 每条都能删，顶部有「清空观察」（两步确认）；
- 删除不是改文件，而是记一条事件（`observation-drop` / `observation-clear` / `forget`），journal 里留痕，重放能重建；
- 接口：`GET /dsh-personality/user-model` 读，`POST` 传 `{action: 'drop-observation', key}` / `{action: 'clear-observations'}` / `{action: 'forget-page', path}`；
- 同一份内容还会写进 `view/USER.md`，可以整份拷走。

## 导出 / 换机

`persona_export` 一次做三件事：

1. 把人格、性格、关系、记忆写成 `view/EXPORT.md`（给人看）；
2. 把用户模型单独写成 `view/USER.md`（可以只拷这一份）；
3. 打一个整包：`view/exports/personality-<时间戳>.zip`，里面有 `manifest.json`、`PROFILE.md`、`USER.md`、`state.json` 和整个 `journal/`。

换机器时把 zip 解开、把 `journal/` 放进新的 `dataDir`，启动后插件会重放 journal 自己重建状态——`state.json` 只是缓存，丢了不心疼。zip 是手写的（store / deflate 两种方式，零第三方依赖），只留最近 `keep=10` 份，旧的自动清。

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
| `persona_export` | 导出：`view/EXPORT.md`、`view/USER.md`，再打一个整包 zip（含 journal，可换机） |
| `persona_remember` | 记一条：标题、正文（可给路径 / 摘要 / 标签 / 权重 / 关联页 `links` / `subject` 选 self 或 user / 依据 `basis`） |
| `persona_observe` | 记一条对老大的观察（key / 一句话 / 原话 `evidence` / 置信度），进用户模型，不进人格记忆 |
| `persona_recall` | 按关键词或路径翻记忆正文（可用 `subject` 只查一边） |
| `persona_recall_debug` | 只读检查历史召回、主题继承、去重和预算裁剪，不返回对话原文 |
| `persona_digest` | 把几条旧记忆压成一条整理页（折叠） |
| `persona_forget` | 软删一条记忆（原文仍留在 journal） |
| `persona_invalidate` | 标一条记忆失效（事实变了 / 早已不成立），原页保留、可再翻到 |

### 验证「继续」是否继承主题

在同一会话里先发一个具体问题，再发「继续」，然后要求模型调用 `persona_recall_debug`，参数用 `{"previous":true}`。这会查「继续」那条消息，而不是查询诊断的这条消息。看“主题继承”和“主题来源”即可判断是否复用了前一个问题，即使没有历史命中也能判断。

- 默认查本会话当前消息。`session_id` 可指定同工作目录的会话；目录未知时仅可查自身。每个会话在内存中保留最近两条用户消息的快照，同一条消息多次生成提示词时只保留最后一次。插件重载或会话缓存淘汰后不可追溯。
- “历史候选”是范围过滤后的消息数。字面和向量命中按各自返回的候选计数，可能重叠；去重数只算补齐展示行数前实际跳过的重复片段。“最终注入”指本插件裁剪后返回的【相关】和【上次】条数，不代表宿主最终发送给模型的内容。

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

- **v0.2**：定期回顾（自检式 digest）+ `grow` 工具 + 里程碑回顾。
- **v0.3**：跨端合并后的冲突体检、更多设备体验优化。

## 更新记录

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

- **内核**：append-only journal + 纯函数 replay；`state.json` 只是缓存，真源是 `journal/`。
- **性格**：六轴（温度 / 主动 / 严谨 / 活泼 / 直接 / 依恋）+ 成长护栏 + 稀有突变 `persona_shift`（7 天冷却、90 天最多 4 次、证据逐字核验）。
- **心情**：愉悦 / 精力 / 紧绷三维，默认 6 小时半衰，启发式情绪标签，六档语气注入。
- **关系**：`生疏 → 熟络 → 亲近 → 信任` 四级台阶；升级要 30 轮 + 3 天且无未解疙瘩，退级掉一级并留疙瘩；道歉 / 示好会把它一点点浇凉（`mend`）。
- **记忆**：`page` / `recall` / `fold` / `forget` / `observation` 事件，索引每轮 ≤3 行 / 300 字，召回取全文，整理只提醒、由对话里的模型决定怎么压，软删保留原文；`subject` 把人格记忆和用户模型分开，后者单独投影成 `view/USER.md`。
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
index.js         接线：配置 → 加载 state → 注入 → 订阅对话 → 写事件 → 持久化
src/journal.js   append-only 事件流（按设备分目录）
src/replay.js    事件 → state（唯一的状态计算逻辑，纯函数）
src/traits.js    六轴 + 成长护栏
src/mood.js      心情基线 / 衰减 / 档位
src/appraisal.js 一句话 → 情绪信号（启发式）
src/memory.js    记忆：强度 / 索引 / 折叠候选 / 检索
src/settings.js  设置页后端：白名单 / 校验 / 原子写 / 同源接口
src/store.js     重放缓存 + 原子写
src/prompt.js    注入块
src/render.js    view/PROFILE.md
src/tools.js     十一个工具
src/git.js       不交互的 git
client/client.js 设置页 UI（模块加载器直接加载，不打包）
```

设计红线（改代码前先读）：

1. **不写 state 到真源** —— 所有写操作都是 append 事件，`state.json` 只是缓存。
2. **不交互 git** —— 失败只记日志 + 退避。
3. **心情不碰性格** —— `appraise` 只产出 `affect`；成长必须有证据且限速。
4. **语气不碰事实** —— 注入块里"不确定就说不确定"永远优先。

## License

MIT
