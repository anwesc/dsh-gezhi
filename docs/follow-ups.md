# v1.0.0 后待办（发布前审查中确认的可延后项）

记录时间：2027-01-01 · 对应发布：v1.0.0（提交 `5068bae` 修复、`76496b6` 发布准备）

以下项目在 v1.0.0 审查时已确认，但判断为不阻断 1.0 发布，留到后续版本处理。

## 稳定性 / 成本

- **在飞异步任务的释放守卫**：`src/wire/growthReview.js`、`src/wire/userReview.js`、`src/wire/consolidate.js` 的 `dispose()` 目前只清计时器；热重载时已经发出的模型/依据复核请求完成后仍可能 `record` 或写计数文件。补 `disposed` 标记、保存并 abort `AbortController`，await 返回后检查；验收：dispose 后不再写事件/计数。
- **向量同步分批落盘**：`src/vectors.js` 的 `syncVectors` 一次把全部 pending 送 embedder，中途失败下次从头重算；每个窗口最多 3000 条。改为分批（如 64/批）每批落盘、保留已完成进度、失败只重试未完成并加单轮上限；补成本/失败恢复测试。
- **依据复核两轮验证**：`src/wire/consolidate.js` 已修 `keep` 更新 `basis.at`、`unsure` 落核对事件；补一个「连续两轮巡检同一页只调用一次模型」的回归测试。

## 客户端体验 / 可访问性

- **「重新读取」覆盖未保存修改**：`client/client.js`（约 2393 行）直接 `setDraft(flat)`，无确认、无请求序号/取消；连续点击可能旧响应覆盖新响应。加未保存变更确认与 requestId（或 AbortController）。
- **会话开关 Chip**：`client/client.js`（约 2772 行）读取不检查 `response.ok`，417/500 的 `{ error }` 会被当成 `effective=true`；失败后成功不清 error；10s 轮询可能覆盖刚 POST 的状态；菜单展开时点 chip 关不掉。验收：错误显示、成功清错、轮询不覆盖、点击可开合、Esc 可关。
- **统一 fetch 错误**：`GraphCard.load` 的 `await response.json()` 没有 catch；客户端多处错误前缀各自为政，抽统一的 `fetchJson`。
- **可访问性 / 主题**：GraphCard 头按钮补 `aria-expanded`、canvas 加键盘可达的文本详情、搜索框补 label、Row 的 hint 与所有控件关联；主题切换时重绘图谱 canvas；去掉 canvas 硬编码颜色与 `S.thumb` 固定白色。
- **组件级测试**：补 `Section` 的 GET/PUT/保存失败/重新读取、`SessionChip` 交互与错误路径、`ThemePicker` 键盘、`GraphCard` 错误路径。

## 结构整理（非紧急）

- `src/settings.js` 约 767 行、6 段相同的 `ctx.inject(['webServer']) → register → effect` 样板，抽 `mountJsonRoute`；`RENAME_PATH/SESSION_PATH/GRAPH_PATH` 等常量统一导出/复用。
- `src/distill.js`、`src/foldBudget.js`、`src/tools.js` 的三份 `uniquePath` 类逻辑与多个 `clip/truncate` 可抽公共文本工具；`src/memory.js` 的 `projectOf` 与 `src/scope.js` 的 `legacyWorkspaceOf` 重复；删除未用导出（`src/unfold.js` 的 `buildUnfoldEvent` 等）。
- `client/client.js` 单文件约 2900 行（HealthCard/GraphCard/UserModelCard/Section/SECTIONS 数据与组件混写）；受单文件 loader 约束，拆分需要引入打包链，建议 1.0 后单独规划；API 前缀常量化、i18n、`__test` 随包下发可顺带清理。
- `package.json` 可补 `engines.node`（测试依赖 Node 24）；考虑为插件加类型声明（JSDoc/types）。

## 低优先级正确性

- `src/replay.js` 的 `touch()` 用 `event.id.split('-')[0]` 统计设备，`deviceId` 形如 `host-xxxx` 时同名主机可能被并成一台；改为显式 device 字段或最长前缀匹配。
- `src/tools.js` 的 `persona_seed` 名字/称呼只 trim，未复用改名时的长度与控制字符校验。

## 发布操作提醒

- 推送前核对 npm 端发布凭据：当前 `.github/workflows/release.yml` 仍从 `secrets.NPM_TOKEN` 注入 `NODE_AUTH_TOKEN` 并显式 `--provenance`；若已切到 Trusted Publishing，按 `docs/release.md` 删掉 token 配置。
- 发布后按 `docs/release.md` 验证 `npm view dsh-gezhi dist-tags.latest dist.tarball` 与 tarball 可下载。
