# 提交到 awesome-dsh-plugin

[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 是插件市场条目的数据源；规则以仓库里的 [contributing.md](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md) 为准。**一个 PR 只新增一个数据文件**，README 由 `data/plugins/*.yml` 生成，不用手工改。

## 提交前核对（2026-12-20，改名后待最后核对）

| 项 | 状态 |
| --- | --- |
| 仓库公开、创建满 1 天 | ✅ 创建于 2026-11-10 |
| `package.json` 有 `dsh.bundle`（`cordis.patch.yml`）和真实可用代码 | ✅ 有完整测试套件 |
| `package.json` 的 `repository.url` 指向本仓库 | ✅ |
| 仓库有 `dsh-plugin` topic | ❌ 目前 topics 是空的——去仓库主页右侧 About 加上 `dsh-plugin` |
| npm 上已有 `dsh-gezhi` | ⏳ `dsh-personality@0.4.0` 已通过 CI 发布；`dsh-gezhi` 待用 `v0.5.0` tag 首发，发布后 `npm view dsh-gezhi version` 核对（npm 发布是推荐项，不是收录硬门槛，但条目有 npm 才完整） |
| `icon` 字段 | 不写。仓库只有 `icon.svg`，列表的 `icon` 只收 GitHub 托管的位图；缺省用 GitHub 头像 |

## 新增文件

路径：`data/plugins/anwesc__dsh-gezhi.yml`。不写注释，英文描述单行、以句号结尾，只讲功能。

```yaml
url: https://github.com/anwesc/dsh-gezhi
name: anwesc/dsh-gezhi
category: identity
description:
  en: "Event-sourced Ge · Memory plugin: a personality, mood and relationship stages grow slowly from long-term conversation and shape how the model talks, with persona memory that can be recalled, organized and synced through git."
  zh: 事件溯源的人格与记忆插件「格·记忆」：性格、心情与关系台阶随长期对话缓慢变化并影响表达；格·记忆支持召回、整理，并可经 git 同步。
```

- `category` 选 `identity`（人格/身份；`memory` 也相关，但主角是「格·记忆」）。
- 不写 `npm` 字段：列表按 `package.json` 的 `repository` 自动关联 npm 包。也不写 `tarball`、`icon`、截图。
- 发布 npm 后可以顺手在 PR 正文里贴 npm 链接。

## PR 标题和正文

标题：`Add anwesc/dsh-gezhi`

正文（勾选框对应上面核对过、完成后的状态）：

```markdown
Adds Ge · Memory (`dsh-gezhi`), an event-sourced persona and memory plugin for DSH.

- Six personality axes evolve only from evidenced, rate-limited events; mood, relationship stages and mends affect tone and prompt context.
- Persona memory (page / recall / fold / forget / user model) is an append-only journal that can be replayed, rendered into PROFILE.md / USER.md, and synced through git.
- Settings UI under the plugin slot, 11 `persona_*` tools, npm package [dsh-gezhi](https://www.npmjs.com/package/dsh-gezhi).

- [x] I added **one file** at `data/plugins/anwesc__dsh-gezhi.yml`
- [x] My repo's `package.json` declares `dsh.bundle`
- [x] My repo is at least 1 day old
- [x] `category` is `identity`
- [x] Description states what the plugin does
- [ ] My repo has the `dsh-plugin` topic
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
