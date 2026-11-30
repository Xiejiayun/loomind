# Reusable packages

- Keep workspace exports pointed at `src` for local development. Mirror public entry points in `publishConfig.exports` using the compiled ESM files; do not make consumers transpile the workspace sources.
- Keep the headless engine in `core`, streaming and AI actions in `ai`, and browser UI and its stylesheet in `editor`. The web app owns authentication, persistence and hosted services.
- From the repository root, `pnpm run pack:packages` builds local tarballs in `dist/packages/`. It does not publish to a registry.
- When changing package exports, dependencies or editor styles, run `pnpm run test:packages` with Chromium installed. Update the standalone example and `docs/PACKAGES.md` if the integration contract changes.

## npm 首发与每日发布

- 只发布 `@loomind/core`、`@loomind/ai`、`@loomind/editor`，按此顺序、同一版本。私有网站用 `workspace:` 别名保留现有导入名；不发布网站、根目录或 Worker。
- 工作流是 `.github/workflows/npm-daily.yml`（Actions → **Publish npm SDK**）。只在 `Xiejiayun/loomind` 的 `main` 构建。`preview` 只生成每日版，`bootstrap` 只生成初始稳定版；两者都不写入 npm。构建 job 用冻结锁文件运行测试，并在工作区外用 npm 安装实际的三个 tarball、构建 React 示例、用 Chromium 验证编辑，再将同一批文件保存为 14 天有效的 artifact。
- 工作流需要先进入默认分支；合并普通代码到 `main` 还会触发现有 **Deploy production**，应遵循已有上线审批。npm 工作流本身不推送 Git、不触发部署、不写 GitHub Releases。

### 一次性配置（包不存在时）

1. 在 GitHub Settings → Environments 核对 `npm` 环境，将部署分支限制为 `main`（仅 branch，不放行 tag）。需要无人值守每日发布时不要设置每次必须人工批准。日常发布不使用 npm secret。
2. 确认三个包名尚未占用，且自己有 `@loomind` 的创建包权限。推荐由 **GitHub Actions 暂存 + npm 网页批准**完成首次发布，无需本机连接 registry：

   - 在 npm 网页创建**最短可用有效期**的 granular access token：Packages and scopes 只选 `@loomind`、权限 **Stage-only**；不勾选 bypass 2FA，不授予组织管理权限。如需准备首发，请在运行前操作，不要提前长期保存。
   - 由账号持有人直接将它保存到 GitHub `npm` **environment secret** `NPM_BOOTSTRAP_STAGE_TOKEN`，不要发给协作者、粘贴到日志或存入仓库。Actions 手动运行 `stage-initial`；它把经过验证的同一批稳定版 tarball 提交到 npm 暂存区，不能直接公开发布。仅这个手动 job 的上传步骤读取 secret。
   - 在 npm 账户菜单 → **Staged Packages** 核对包名、版本、tag `latest` 及内容，对照 Actions 摘要与 artifact，依次批准 `core`、`ai`、`editor` 并完成 2FA。批准后等待 npm 的恶意软件扫描：成功上传并不代表已经公开可安装。完成后移除 GitHub 临时 secret 并在 npm 撤销 token。参见 [npm Staged publishing](https://docs.npmjs.com/staged-publishing/)。

   **不使用临时 secret 的另一条路径**：手动运行 `bootstrap`，下载并解压该次运行的 artifact，核对源提交及 SHA-512。从可访问**官方 registry**的可信终端用浏览器登录做一次真实首发；不要上传占位包、不要在镜像登录。以下以初始版本 `0.1.0` 为例：

   ```sh
   npm login --auth-type=web --registry=https://registry.npmjs.org/
   npm whoami --registry=https://registry.npmjs.org/
   npm publish ./loomind-core-0.1.0.tgz --access public --tag latest --ignore-scripts --registry=https://registry.npmjs.org/
   npm publish ./loomind-ai-0.1.0.tgz --access public --tag latest --ignore-scripts --registry=https://registry.npmjs.org/
   npm publish ./loomind-editor-0.1.0.tgz --access public --tag latest --ignore-scripts --registry=https://registry.npmjs.org/
   ```

   两种路径都要用 `npm view @loomind/core@0.1.0 dist.integrity --registry=https://registry.npmjs.org/` 等命令与 Actions 摘要核对三个包。若部分首发成功，先核对已发布及待审批包，**只补缺失的包**（暂存途径可重跑失败的 matrix job）。已有包不要重复首发。终端登录可以用 `npm logout --registry=https://registry.npmjs.org/` 结束。
3. 在 npm 网页上对**每个包**选择 Settings → Trusted publishing → GitHub Actions。填写 GitHub 用户 `Xiejiayun`、仓库 `loomind`、工作流文件名 `npm-daily.yml`（不含目录）、环境 `npm`，允许 **publish**。不需要 `NPM_TOKEN`。参见 [npm Trusted publishing](https://docs.npmjs.com/trusted-publishers/)。
4. 手动运行 `publish`，逐个核对 `npm view @loomind/core@daily version dist.integrity dist.attestations --registry=https://registry.npmjs.org/` 等三个包的结果与 Actions 摘要。确认无误，再在仓库 Settings → Secrets and variables → Actions → **Variables** 把 `NPM_DAILY_ENABLED` 设为字符串 `true`。未配置时定时发布关闭；手动预览和发布不受此开关影响。

### 定时、重试与停发

- 每日 UTC 00:00（北京时间 08:00）触发工作流，GitHub 排队可能延迟。即使代码未变也发布 `<基础版本>-daily.YYYYMMDD` 到 `daily`，不改 `latest`。日期取工作流首次创建时间的上海日期，而非重跑时间。安装 `@daily` 不会自动更改其他项目的 lockfile。
- 公开仓库连续 60 天没有仓库活动时，GitHub 会自动禁用定时工作流。检查 Actions 的运行历史，必要时在该工作流页点 **Enable workflow** 后手动运行 `publish`；不会补发错过的日期。参见 [GitHub schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)。
- 只有每日发布 job 能获取 GitHub OIDC 凭据；它不安装项目依赖或重打包。先检查所有包，再依次发布；每个包为 npm 扫描与 registry 可见性预留 20 分钟，核对 SHA-512、精确内部依赖、`daily` 和 npm provenance 记录。超时先查询公开版本和扫描状态，不要盲目重复上传。失败时优先在**原运行**选择 **Re-run failed jobs** 使用相同 artifact；同一天不覆盖不同内容，不将标签退回旧版本。不匹配时查看原 artifact 和 npm 记录，不要删除版本后重发。
- 将 `NPM_DAILY_ENABLED` 设为 `false` 可暂停之后的定时发布；要紧急停发，还应取消正在运行的 job，并在 npm 移除各包的 trusted publisher。已发布版本不会被自动删除；受影响宿主应固定到上一个已验证的精确版本。修复后先手动验证，再恢复定时开关。
