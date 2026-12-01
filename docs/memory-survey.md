# 记忆方案调研：该按哪个做

调研时间 2026-12。四家都是 primary source（自己下载包读代码，不靠二手文章），版本固定在下面。
二手来源只有一篇知乎长文（《AI Agent 记忆系统工程》），只当线索用，其中的 star 数与百分比无出处，本文不采。

## 受访对象

| 方案 | 版本 | 取法 | 关键文件 |
| --- | --- | --- | --- |
| mem0 | 2.2.1 | `pip download mem0ai` 的 wheel | `mem0/configs/prompts.py`、`mem0/memory/main.py`（3912 行） |
| Graphiti | 0.32.1 | pypi sdist | `graphiti_core/edges.py`、`graphiti_core/prompts/dedupe_edges.py` |
| Letta | 0.16.8 | pypi sdist | `letta/schemas/block.py`、`letta/constants.py`、`letta/agents/letta_agent.py` |
| LangMem | 0.0.30 | pypi sdist | `src/langmem/knowledge/extraction.py` |

## 四个维度上各自怎么做

### 1. 写入门控：什么时候才写

**mem0 现在的做法是「只做加法」。** `mem0/configs/prompts.py:468` 的 `ADDITIVE_EXTRACTION_PROMPT` 开篇就把职责钉死：
> Your sole operation is ADD — a precise, evidence-bound processor.

它给提取器三份输入：新消息、会话摘要、**最近已提取的记忆（最多 20 条）**——后者是去重的主参考（`prompts.py:503`）；已有记忆只用来「关联」，明令不许从已有记忆里再抽新条目（`prompts.py:511`）。抽取到的东西用 `linked_memory_ids` 挂到相关旧记忆上（`prompts.py:513`），而不是覆盖旧记忆。

它还划了不写清单（`prompts.py:490-493`）：模糊的性格评价（"你看起来很有热情"）、套话应答、助手对自己能力的元评论——除非用户明确确认。

**值得注意的时间线**：`DEFAULT_UPDATE_MEMORY_PROMPT`（ADD/UPDATE/DELETE/NONE 四操作裁决，`prompts.py:176`）仍在包里，但 2.2.1 的 `add()` 走的是 additive 路径，四操作只当可自定义的遗留入口。**上游自己已经从"判决式更新"退回到"追加 + 链接"。**

**LangMem 的写法是一段 40 行指令**（`extraction.py:185`），三件事：Extract & Contextualize（不确定的加置信度 p(x) 与理由）→ Compare & Update（合并冗余、提高信息密度、删错的）→ Synthesize & Reason（归纳模式与原则）。它的删除能力默认是关的：`create_memory_manager(..., enable_deletes: bool = False)`（`extraction.py:544`，构造器默认在 `:226`）。

### 2. 冲突与失效：新旧事实冲突怎么办

**Graphiti 给出了最严的判据**（`prompts/dedupe_edges.py:44`）。系统提示第一句就是：
> NEVER mark facts as contradicted unless the new fact explicitly makes the old fact false.

用户提示把禁区列得很细：不许因为「时间更近」「episode 日期」「周报式快照」「标题写着 updates」就判矛盾；不许因为「同一个人在同一个项目上干活」就判掉他的角色/负责权（`dedupe_edges.py:89`）。

它的记忆模型是双时间：边上同时有 `valid_at`（事实开始成立）与 `invalid_at`（事实不再成立），注释写得很清楚——"use invalid_at to find when the fact stopped being true"、"soft deadlines are not invalid_at"（`graphiti_core/edges.py:243-252`）。

### 3. 过期与清理

mem0 只有硬 TTL：payload 里存 `expiration_date`，到期就过滤掉（`mem0/memory/main.py:442 _payload_is_expired`）。2.x 的"衰减"配置不在开源包里（在 `notices.py` 的付费提示里），**没有可抄的衰减公式**。

Letta 没有衰减，它用**容量**兜底：核心记忆拆成两块（`DEFAULT_BLOCKS = [Human, Persona]`，`schemas/block.py:131`），每块一个硬字符上限 `limit`（默认 `CORE_MEMORY_BLOCK_CHAR_LIMIT = 100000`，`constants.py:435`）。上下文超了先摘要、再强清（`agents/letta_agent.py:1591`、`:1604`）。

### 4. 检索与注入预算

四家都没有我们这种「段落优先级裁剪」。Letta 最接近，但它只是两块各给一个上限，超了就报错/让模型重写；真正溢出时靠摘要 + 强清（同上）。**这一块我们已经是领先的**：`src/prompt.js` 的 `PRIORITY` + `fitBlocks` 按 floor→core→style→memory→context→hint 依次丢，最后才硬截。

## 结论：分四件事抄，不要整包抄

1. **写入**抄 mem0 的 ADD 化：一个只做加法的提取器 + 近期已写清单去重 + 关联而非覆盖。理由：我们本来就是 append-only 事件流 + `page.links`，结构天然对得上；上游 2.x 也已经证明判决式更新更难做对。
2. **冲突**抄 Graphiti 的判据：只有新事实**显式**让旧事实变假才失效，不许拿「最近没提」「有新进展」当矛盾。理由：我们现有 12 条记忆全是项目约定与架构事实，代码一改就「看起来过时」，但绝大多数并没有被推翻。
3. **删除**抄 LangMem 的默认值：不自动删。失效只标状态（`invalidAt` / `staleAt`），真删仍走人手动 `persona_forget`。
4. **预算**保持我们自己的段落优先级裁剪，不引入 Letta 的块限额。

**明确不采纳**：文章里的 `weight = base × e^(-λ·age)` 与 ACTIVE→STALE→ARCHIVED 状态机（无源码出处，且把"没被访问"当"该淘汰"对项目记忆是反的）；mem0 的四操作 UPDATE 裁决（上游自己已弃用）。

## 我们现在的差距（对着自己的代码）

- `src/memory.js:98 strengthOf` 只有时间衰减 + 召回加成，没有「失效」概念——被推翻的记忆和只是变冷的记忆长得一样。
- `src/replay.js:206 case 'page'` 有 `forget`（软删）和 `supersededBy`（折叠），但没有 `invalidAt`。
- `src/remind.js:21 SIGNALS` 只是「提醒该记」，不是「判断该不该记」的门控；`AUTO`（:79）只覆盖少数结构化草稿。
- `src/health.js:35 buildHealth` 五项检查里没有「有几条该整理/该验证」——索引满没满被当成了健康度，所以红灯一直亮。

## 落地顺序

1. **写入门控**：新增 `src/gate.js`，把「明确偏好直接写 / 推断事实置信度 ≥0.7 才写 / 一次性操作不写 / 模糊评价不写」变成 `persona_remember`、`persona_observe` 的前置判断，两套 prompt 按 `subject` 分（self / user）。
2. **失效状态**：`page` / `observation` 加 `invalidAt` 与 `invalidates`（被哪条记忆推翻），`replay.js` 加 `invalidate` 事件，`strengthOf` 对失效项直接归零；`health.js` 的索引检查换成「几条款该整理」。
3. **（延后）程序性记忆**：给约定类记忆挂 `validity_basis`（依据哪个文件/接口/命令），依据变了才标记待验证。
