# 工程版本与 CI 验证记录

## 运行时约定

| 用途 | 版本约定 | 依据 |
| --- | --- | --- |
| CI、生产构建、本地默认 | Node 22，至少 22.13.0 | `.nvmrc` 选择 22；锁定的 `pdfjs-dist@6.5.438` 要求 22.13+ |
| npm 发布 CLI | Node 24.22.3 | `npm-daily.yml` 的现有精确版本，保留暂存与 trusted publishing 路径 |
| 本地开发替代版本 | Node 24 或 26 | 根 `engines` 明确允许的偶数主版本；不把未来主版本自动纳入支持 |
| 包管理器 | pnpm 12.21.0 | 根 `packageManager`、`engines.pnpm` 与现有工作流一致 |

根目录是私有开发工作区；此处的 Node 约定不是浏览器 SDK 的运行时要求。P10 准备提交相对其基线没有升级应用依赖，原应用依赖锁文档逐字不变。声明 `packageManager` 后，pnpm 12 原生生成了 167 行独立 YAML 文档，锁定 pnpm 12.21.0 及各平台 `@pnpm/exe` 的版本与 integrity；保留这段 `packageManagerDependencies` 元数据，使首次运行不再补写管理器锁。

## Windows 本地单测并发

Windows 默认的 `pnpm test` 同时运行至多两个测试文件工作进程，避免按全部逻辑处理器并发启动本地 D1/Worker 夹具与大图编解码。非 Windows 平台和独立基准配置不变。多个工作树可以分别启动开发服务，但同一台机器上的全量单测仍应错开。单测超时预算、查询数量与性能断言均保留；用 `pnpm test --no-file-parallelism` 做诊断对照，不把单独重跑当作默认门禁结果。

## CI 重复工作的证据

已完成的 [CI run 46407128523](https://github.com/Xiejiayun/loomind/actions/runs/46407128523)，源提交 `9e52de17dcd0a98503e7c98a3204cbf63c256dca`（PR #122），Verify 总计 **12m12s**：

| 步骤 | GitHub Actions 墙钟时间 |
| --- | ---: |
| Type-check | 28s |
| Test | 19s |
| Build | 37s |
| Install test browsers | 38s |
| Verify installable packages | 38s |
| Verify mobile browser flows | 9m14s |

日志显示，独立 Type-check 后的 web `build` 又执行一遍 web typecheck；全部 SDK 已在 Build 完成后，`test:packages` 的 `pack:packages` 又通过 `prepack` 重建一次 SDK。日志内 web Vite 构建为 10.84s，独立消费者 Vite 构建为 7.71s；这两次打包面向不同入口，都必须保留。步骤时间包含进程、包管理器与其他开销，不能把整个 Build 或包验证步骤都算作可节省时间。浏览器流程才是本次运行的主要耗时；本改动未减少其覆盖。

## 调整后的构建路径

P10 落地当时 CI 曾按以下顺序运行：冻结安装 → 全量类型检查 → 单测 → `build:ci` → 安装浏览器 → 发布脚本/生命周期测试与真实安装包检查 → 全量浏览器流程。（注：后续浏览器 E2E 流程已迁至手动工作流 `.github/workflows/e2e-manual.yml`，PR CI 现由 `scripts/ci-scope.mjs` 按变更范围门禁，详见 `AGENTS.md` 与 `docs/DEPLOYMENT.md`。）

`build:ci` 依次构建所有 SDK、构建 web assets，并立即把同一次运行的 SDK 输出打成 tarball。打包时仅跳过已由前一步完成的 `prepack` 构建；若包添加 `prepare`、`postpack` 或额外 `prepack` 工作，脚本会在构建前报错，要求重新评估流程。脚本打印三个阶段的实测时间，便于后续 CI 比较。

安装包检查仍调用原 `scripts/test-packages.mjs`：检查归档元数据，在工作区外安装实际 tarball，构建 React 消费者并用 Chromium 检查导出、CSS 和编辑行为。没有复用其他任务、提交或跨运行缓存中的 tarball。

公共 `pnpm build`、各包 `prepack`、`pnpm run pack:packages` 和 `pnpm run test:packages` 保留原有完整行为；直接调用 `build:assets` 只生成前端资源，不能替代类型检查。生产工作流继续在 reusable CI 通过后重建已校验提交，保留 main/SHA 复核、数据库恢复点和部署后健康检查。npm 发布工作流不变。

## 准备提交的本地验证

以下数字来自 P10 准备提交 `62566c4d8f22fd0d919f71ba81472c15d5034455`（基于 `1073aa1`）的整合前验证，不代表纳入 P2–P9 后最终提交的测试总数或 CI 结果。最终 PR、提交和验证状态在 [REVIEW_STATUS.md](REVIEW_STATUS.md) 更新。

准备阶段用独立 Windows 工作树验证，Node 22.23.5 从官方发布站下载并核对 SHA-256，Node 26.13.0 为现有开发运行时。官方 npm registry 在本机不可达，pnpm 验证使用已锁定版本和 integrity 对应的可达镜像；临时 URL 替换在 `finally` 中逐字节恢复，保留全部依赖策略检查。

- Node **22.23.5**：全工作区类型检查通过；35 个 Vitest 文件、258 项用例通过；14 项构建生命周期/发布脚本测试通过；优化构建、常规 `prepack` 和工作区外安装包的 React 构建/Chromium 编辑检查通过。
- Node **26.13.0**：全工作区类型检查、35 个 Vitest 文件的 258 项用例、14 项脚本测试、公共 `pnpm build`（含 web typecheck）与完整 `pnpm run test:packages` 全部通过；后者包含工作区外 React 构建和 Chromium 编辑/CSS 检查。
- Node **24.22.3**：保留现有 npm 工作流的版本与步骤；本轮没有额外执行 Node 24 发布任务。
- **冻结安装**：在 Node 22.23.5 和 26.13.0 下分别运行 `pnpm install --frozen-lockfile`，均通过且未改变任何锁数据。原应用依赖文档与基线完整比对相同，所有 registry URL 已恢复 canonical；仅保留 pnpm 原生生成的管理器元数据。供应链策略检查保持启用。
- **打包等价性**：Node 22 的 `build:ci`、Node 22 常规 `pack:packages` 和 Node 26 公共 `test:packages` 生成的三个 tarball，SHA-512 在三组间逐一相同。常规打包日志确认三个 SDK 都执行了 `prepack`。
- **工作流与文档**：Actionlint 1.7.12 检查全部工作流通过；独立复核确认 CI 各门禁和历史链接。生产及 npm 发布工作流保持原文。

Node 22 本机单次计时：SDK 构建 **20.05s**、web assets **43.21s**、立即打包 **0.39s**，`build:ci` 总计 **64.30s**；另一次常规 `pack:packages`（含重复构建）为 **19.45s**。这些是在共享 Windows 主机上取得的诊断计时，不是稳定基准或线上提速百分比。GitHub Actions 的新耗时须由该 PR 的真实运行确认，不能拿本地耗时直接推导线上收益。

## 2026-12-01：组合准备提交的验证

截至 2026-12-01（Asia/Shanghai），组合准备提交 `bc7f6b22ac266a2f6b168658f661bf53b95327d5` 在独立工作树完成了以下 Node **22.23.5** 验证。它组合了本轮各项准备改动，不是最终 main，也不是 P10 本 PR 的最终提交；上节的 258 项 Vitest 与本节的 384 项来自不同阶段，均保留各自范围。

- 冻结安装、全量类型检查、**384 项 Vitest** 和 **14 项构建生命周期／发布脚本测试**通过；Actionlint 检查通过。
- `build:ci` 构建 SDK 和 web assets，并立即生成新的 tarball；工作区外消费者安装这批实际 tarball 后的构建与 Chromium 验证通过，包含中文 PDF 检查。没有用旧归档替代本次构建结果。
- 完成三次无界面编辑器基准，保留提交、运行时与每阶段样本记录。这些是同一组合提交的诊断基线，不构成浏览器交互、生产性能或 GitHub CI 提速结论；基准范围见 [PERFORMANCE.md](PERFORMANCE.md)。

P10 的最终状态以本 PR 对应提交的 GitHub 检查为准；合并、部署和生产检查分别记录在 [REVIEW_STATUS.md](REVIEW_STATUS.md)。

## 2026-12-01：P10 正式分支的本地验证

最后一项从已合并 P9 的 `b454531a047abf1d4cd3d8cb4dc0c84d08671c87` 开始，在 Node **22.23.5**、pnpm **12.21.0** 下重新完成冻结安装、全量类型检查、45 个文件的 **384 项 Vitest**、**14 项脚本测试**、公共 `pnpm build`、`pnpm run build:ci` 和 Actionlint。

随后将该次 `build:ci` 刚生成的三个 tarball 安装到工作区外，验证 Node 导出入口、AI 流、编辑器 CSS、React 编辑回调与中文 PDF 导出，均通过。本次 SDK／web assets／立即打包的本机诊断计时分别为 33.39／30.06／0.96 秒；它们不构成 CI 提速比例。临时镜像 URL 已逐字节恢复，供应链校验保持启用。

这些是本次正式分支的本地结果；本 PR 仍需在最终提交上通过完整 CI（包含 Chromium/WebKit 浏览器套件）后才能合并，生产发布结果由独立的发布工作流确认。
