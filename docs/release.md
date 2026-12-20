# CI 与发布

CI 和发版都跑在 GitHub Actions 里，配置在 `.github/workflows/`。

## CI

`.github/workflows/ci.yml` 在 push 到 `main`、pull request、手动触发时运行：

- `test`：Ubuntu + Windows，Node 24，`npm ci` → `npm test`。
- `quality`：`test` 通过后跑 [dshq](https://github.com/Seramys/dshq) 质量门禁（`plugin: .`、`allow-untested: true`、`fail-on: error`）。warning 不卡 CI，error 才卡。

`package-lock.json` 要和 `package.json` 一起提交；两边不一致时 `npm ci` 会失败。

## 发布

`.github/workflows/release.yml` 监听 `v*.*.*` tag。发一个版本：

1. 改 `package.json` 和 `package-lock.json` 的 `version`，在 CHANGELOG.md 的「更新记录」加一节，提交并 push 到 `main`。
2. 打 annotated tag，**tag 的说明就是 GitHub Release 的正文**，然后 push：

   ```bash
   git tag -a v0.5.2 -m "release v0.5.2

   - 一两句这一版改了什么"
   git push origin v0.5.2
   ```

3. workflow 依次：`npm ci` → `npm test` → 校验 tag 与 `package.json` 版本一致 → 这个版本已经发过就跳过 → `npm publish --access public`（自动带 provenance）→ 用 tag 说明建 GitHub Release。同一个 tag 重跑是幂等的。

手动触发（Actions → Release → Run workflow）默认 `dry_run: true`，只跑测试和发布前检查，不发包；取消勾选才发当前 `main` 的版本，手动触发不会建 GitHub Release。

常见失败：tag 和 `package.json` 版本对不上；npm 凭据失效；npm 上还没有这个包；Trusted Publisher 没配置或没勾 **Allow npm publish**。

## 当前的 npm 凭据

`dsh-personality@0.4.0` 的首次发布走的是临时引导：用 GitHub Actions secret `NPM_TOKEN` 提供 npm 发布凭据。当前 `release.yml` 的 Publish 步骤仍从 `secrets.NPM_TOKEN` 读取 `NODE_AUTH_TOKEN`。换仓库名或换包名时要确认 token 对新包名 `dsh-gezhi` 有发布权限；token 只放在 GitHub secret，不写进仓库。

## 切到 Trusted Publishing（待办）

npm 上必须已经有这个包，才能配置 Trusted Publisher；而这个配置又要靠一次成功发布来验证。`dsh-gezhi` 首次发布成功后，在 npmjs.com → `dsh-gezhi` → Settings → Trusted publishing 添加 GitHub Actions：

| 项 | 值 |
| --- | --- |
| Organization or user | `anwesc` |
| Repository | `dsh-gezhi` |
| Workflow filename | `release.yml`（只写文件名） |
| Environment | 留空 |
| Allowed actions | 勾上 **Allow npm publish** |

新配置默认只允许 npm stage publish，不勾 `npm publish` 会失败。之前给 `dsh-personality` 配置时被 npm 的 2FA 安全密钥/密码验证卡住了，这一步需要账号主人完成验证。

配好后，把 `release.yml` 的 Publish 步骤里的 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` 去掉，保留 `permissions.id-token: write` 和 `registry-url` 即可用 OIDC 发布，之后可以撤销 `NPM_TOKEN`。**新建的 Trusted Publisher 要在 2 天内完成一次成功发布**，否则过期，需要删掉重建。

## 安装与验证

发布后等 registry 稳定，再确认版本和 tarball 真的可用（`npm publish` 打印成功不算数）：

```bash
npm view dsh-gezhi dist-tags.latest dist.tarball
npm pack dsh-gezhi@0.5.2 --dry-run
npm install dsh-gezhi
```

npm 对新包可能有一小段时间的占位：`latest` 暂时是 `0.0.0-stage`，或者版本登记了但 tarball 还 404。等几分钟再查；必要时重跑 workflow。最终 `dist-tags.latest` 必须是目标版本，tarball 必须能下载。
