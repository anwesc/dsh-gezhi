# 提交到 awesome-dsh-plugin

[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 是插件市场条目的数据源；规则以仓库里的 [contributing.md](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md) 为准。**一个 PR 只新增一个数据文件**，README 由 `data/plugins/*.yml` 生成，不用手工改。

## 提交前核对（2026-12-21，已核对）

| 项 | 状态 |
| --- | --- |
| 仓库公开、创建满 1 天 | ✅ 创建于 2026-11-10 |
| `package.json` 有 `dsh.bundle`（`cordis.patch.yml`）和真实可用代码 | ✅ 有完整测试套件 |
| `package.json` 的 `repository.url` 指向本仓库 | ✅ |
| 仓库有 `dsh-plugin` topic | ✅ 已打 `dsh-plugin`（另有 `dsh`、`deepseek-harness`、`memory`、`persona`） |
| npm 上已有 `dsh-gezhi` | ✅ `npm view dsh-gezhi version` 为 `0.6.0`，与 `latest` 一致且 tarball 可下载（npm 发布是推荐项，不是收录硬门槛，但条目有 npm 才完整） |
| 工具数量 | ✅ `src/tools.js` 注册 14 个 `persona_*` 工具，`test/plugin.test.js` 按 14 个断言（PR 正文不要写旧的 11 个） |
| 本地过一遍条目校验 | ✅ 用 `generate-readme.mjs` 在本地校验 `anwesc__dsh-gezhi.yml` 通过；列表里无重复条目 |
| `icon` 字段 | 不写。仓库只有 `icon.svg`，列表的 `icon` 只收 GitHub 托管的位图；缺省用 GitHub 头像 |

## 新增文件

路径：`data/plugins/anwesc__dsh-gezhi.yml`。不写注释，英文描述单行、以句号结尾，只讲功能。

```yaml
url: https://github.com/anwesc/dsh-gezhi
name: anwesc/dsh-gezhi
category: identity
description:
  en: "An event-sourced persona and memory plugin: six personality axes, mood, and relationship stages evolve through long-term conversation and shape how the model talks, while persona memory can be recalled, organized, and synced through git."
  zh: "事件溯源的人格与记忆插件「格·记忆」：六项性格轴、心情与关系台阶随长期对话演变并影响表达；人格记忆支持召回、整理，并可经 git 同步。"
```

- `category` 选 `identity`（人格/身份；`memory` 也相关，但主角是「格·记忆」）。
- 不写 `npm` 字段：列表按 `package.json` 的 `repository` 自动关联 npm 包。也不写 `tarball`、`icon`、截图。
- npm 已发布，PR 正文里已贴包链接。

## PR 标题和正文

标题：`Add anwesc/dsh-gezhi`

当前提交：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25358>（2026-12-22 00:37 重新提交，重新 fork 并基于当时最新 `upstream/main`；仅新增 `data/plugins/anwesc__dsh-gezhi.yml` 一个文件；正文开头注明是 #25241 的重提）。

之前提交的 <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25241>（2026-12-21，`generate-readme.mjs` 本地校验通过，16706 条）已于北京时间 2026-12-22 00:05 关闭、未合并：它的 head fork `anwesc/awesome-dsh-plugin` 被删除，GitHub 自动关闭来自已删 fork 的 PR。无评论或评审，`PR check` 通过。

正文（勾选框对应上面核对过、完成后的状态）：

```markdown
Re-submission of #25241 — the previous fork was deleted, which auto-closed that PR; no review changes were requested.

Adds Ge · Memory (`dsh-gezhi`), an event-sourced persona and memory plugin for DSH.

- Six personality axes, mood, and relationship stages evolve through conversation and feed into the prompt tone.
- Persona memory (remember / recall / digest / forget / user model) is an append-only journal projected into PROFILE.md / USER.md and synced through git.
- Settings UI in the left sidebar, 14 `persona_*` tools, npm package [dsh-gezhi](https://www.npmjs.com/package/dsh-gezhi).

- [x] I added **one file** at `data/plugins/anwesc__dsh-gezhi.yml` — that single file is the whole submission. The READMEs are regenerated on `main` after merge: don't edit them by hand, and you don't need to commit them either
- [x] My repo's `package.json` declares **`dsh.bundle`** (not just `dsh.client`)
- [x] My repo is at least **1 day old**
- [x] `category` is one of `agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun`, and themes/skins go under `theme` — I used `identity`
- [x] Description states what the plugin does, no superlatives
- [x] My repo has the `dsh-plugin` topic
```

## 提交步骤

最省事的是在 GitHub 上打开 awesome-dsh-plugin，Add file → Create new file，文件名填 `data/plugins/anwesc__dsh-gezhi.yml`，粘贴上面的 YAML，然后 Propose new file、填标题和正文、Create pull request。

想在本地先过一遍和 CI 相同的条目校验（可选）：

```bash
gh repo clone awesome-dsh-plugin/awesome-dsh-plugin
cd awesome-dsh-plugin
# 把上面的 YAML 存到 data/plugins/anwesc__dsh-gezhi.yml
npm ci
node scripts/generate-readme.mjs   # 校验条目；会顺手重新生成 README，提交时只 add 你的 yml
```

校验通过后，只把 `data/plugins/anwesc__dsh-gezhi.yml` 放进 commit、push 到你 fork 的分支并发 PR。之后按维护者的 PR 评论改即可。
