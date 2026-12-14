# Loomind 生产发布

目标是现有 Cloudflare 账号中的 `loomind` Worker、`DB` 绑定的 D1 数据库和 [loomind.jeremyxie.com](https://loomind.jeremyxie.com/)。`apps/web/wrangler.jsonc` 是 Worker 名称、账号、D1 ID、域名及公开变量的来源。发布命令使用仓库锁定的 Wrangler 4.164.0。

## GitHub 仓库管理员一次性配置

1. 在 **Settings → Environments** 创建 `production`，并将 deployment branches 限制为 `main`。可配置 required reviewers；配置后，审批人应检查 CI、人工验收记录和待部署的完整提交 SHA。未配置时，按下文[发布授权与执行](#发布授权与执行)记录本次人工作业审批；不要绕过已配置的审批或分支保护。
2. 在 **Settings → Secrets and variables → Actions → Variables** 设置以下仓库变量。变量是目标标识，不是密钥：

   | 变量 | 值 |
   | --- | --- |
   | `CLOUDFLARE_ACCOUNT_ID` | `9198bde6a94accd267e7ead951ed037e` |
   | `CLOUDFLARE_WORKER_NAME` | `loomind` |
   | `CLOUDFLARE_D1_DATABASE_ID` | `20f4062e-5a50-46f1-b74b-c48acc0e1ad4` |
   | `LOOMIND_PRODUCTION_URL` | `https://loomind.jeremyxie.com` |

3. 在 **production 环境的 Secrets** 设置 `CLOUDFLARE_API_TOKEN`。令牌必须属于上表账号，并允许读取现有 Worker deployment 和 secret 名称、读取 D1 Time Travel、应用 D1 迁移，以及部署 Worker 和现有自定义域名。按 Cloudflare 最小权限原则配置；不要把令牌放入仓库变量、`wrangler.jsonc` 或命令参数。
4. 为现有 Worker 配置 `GOOGLE_CLIENT_ID`、`TURNSTILE_SECRET`、`SESSION_SECRET`。启用真实 Pro 另需 `PRO_LLM_BASE_URL`（如 `https://gateway.example/v1`）和 `PRO_LLM_API_KEY`。生产 Wrangler 配置启用 `PRO_WEB_SEARCH_REQUIRED=true`。每次生成前，Worker 都用同一网关和 `PRO_LLM_MODEL` 调用 `/responses`，要求执行 `web_search_preview`。网关须返回已完成的 `web_search_call`，且 `action.type` 为 `search`，才能继续生成。`AUTH_ORIGIN` 和 `TURNSTILE_SITE_KEY` 也由 Wrangler 配置提供。
5. 为 `main` 设置分支保护，要求 GitHub Actions 的 **CI / Verify** 检查成功，并禁止跳过必要审查。CI 通过 `scripts/ci-scope.mjs` 按变更范围分级门禁：
   - **纯文档/元数据变更**（`docs/**`（不含被单测执行的 `docs/recovery/*.js`）、`**/*.md`、`.gitignore`、`apps/web/.dev.vars.example`、`OFL.txt`）：跳过重量级 CI（PR 仍上报通过的 **CI / Verify**），且合入 `main` 时不触发自动生产部署。
   - **仅 Web 应用 / Worker / 迁移 / 测试变更**：PR 运行冻结安装、Lint、类型检查、单元测试和 Web 构建，跳过与本次改动无关的 SDK Tarball 容器验证。
   - **SDK 源码/清单、`examples/embedded-editor`、打包脚本、根工具链或 `ci.yml`/`npm-daily.yml` 变更**：PR 额外执行 `build:ci` 及 Chromium `Package verification`；改动 `evals/ai-intent/**` 或 `packages/ai/src/intent.ts` 时额外执行离线意图评估测试。
   - **生产部署触发边界**：仅当合入 `main` 的变更影响 Web 前端、Worker、D1 迁移、`packages/*/src`、根依赖/配置时才自动触发 `Deploy production`；仅修改文档、测试（`apps/web/test/**`、`apps/web/e2e/**`、`packages/*/test/**`）、`evals/**`、`examples/**`、`scripts/**`、`.github/**` 或测试/Lint 配置时不自动触发生产部署（手动 `workflow_dispatch` 始终可用）。
   - **生产门禁复用与构建**：`Deploy production` 调用复用 CI 执行全量 Lint、类型检查、单元测试与 Web 构建，跳过已在 PR CI 与 `npm-daily` 中校验的 SDK Tarball 容器验证；进入 `deploy` 作业后在受审批提交上独立构建 `apps/web/dist`（避免审批等待超过 artifact 保留期）并保留全部发布前配置/远端 Secret/D1 Time Travel/`main` SHA 复核与部署后健康检查。浏览器 E2E 已移出 CI 和生产发布门禁；可在 Actions 按需运行 [E2E (manual)](../.github/workflows/e2e-manual.yml)，或在本地构建后运行 `pnpm test:mobile`。手动 E2E 失败诊断保留七天。

如果未配置环境 required reviewers，或 GitHub 仓库计划不支持该能力，使用下文的人工作业审批记录作为等效控制。仅创建一个名为 `production` 的环境不会自动产生审批门槛。

## Cloudflare 账号一次性配置

部署 `METRICS` 绑定前，在[目标账号的 Analytics Engine 页面](https://dash.cloudflare.com/9198bde6a94accd267e7ead951ed037e/workers/analytics-engine)核对账号与 `apps/web/wrangler.jsonc` 一致；服务尚未启用时点击 **Enable**。这是账号级的一次性设置，同一账号后续发布无需重复开通。启用时核对当前[价格与额度](https://developers.cloudflare.com/analytics/analytics-engine/pricing/)及界面提示；如果出现新增付费、升级或条款确认，按实际内容另行确认其授权范围。

启用后即使显示 **Create Dataset**，也不需要手动创建 `loomind_metrics`。成功部署已配置绑定的 Worker 后，[首次写入会自动创建数据集](https://developers.cloudflare.com/analytics/analytics-engine/get-started/)。本地绑定的 `remote: false`、部署 dry-run 和 CI 通过均不能证明目标账号已启用服务或生产写入已成功；生产数据核验遵循[观测说明](OBSERVABILITY.md#operations-and-validation-limits)。

## 发布授权与执行

在本流程的生产发布上下文中，用户明确要求“部署”“发布”“上线”本次变更，或确认已经提出的部署，即构成所指范围的生产发布授权。无需再次询问同一授权；检查通过后，应持续完成合并、GitHub Actions 发布和生产健康核验。普通的实现、修复或 PR 请求不自动授权生产发布。

若 `production` 未配置 required reviewers，在发布记录中关联用户的明确授权、对应变更范围和最终待部署的完整提交 SHA，即可满足该次发布的人工作业审批，无需另行索取同一批准。已配置 required reviewers 时，仍须完成该环境要求的审批；用户授权不允许取消或绕过它。

用户授权不替代 CI、分支保护、`main`/SHA 复核、恢复点、实际配置的环境审批或发布后检查。遇到 required reviewers、权限或其他真实阻塞时，说明具体所需审批或操作；不得绕过保护，也不要将已经取得的发布意图重新作为确认问题。

## 发布顺序

1. 在合并前完成 PR 审查、CI 和人工验收，并记录验收 SHA。至少检查首页、登录、工作区创建和切换导图、保存重开、退出；同步变更还需验证独立账号并发编辑、断网重连后两份修改都保留、全新浏览器能打开最终版本。自动浏览器 E2E 可按需单独运行，不再阻塞 CI 或发布。
2. 已取得上述生产发布授权且检查通过后，继续合并，无需重复确认。符合上文生产触发范围的变更推送或合并至 `main` 后会触发 `Deploy production`；未自动触发或需要重试时，在 Actions 针对 `main` 手动运行（可选 `reason`）。不能假定仓库实际配置了环境审批人。
3. 工作流重新运行 CI，在 `production` 环境发布（若配置了 required reviewers，先等待审批）。发布作业构建并检查 `main` 仍指向同一提交，核对配置、远端 Worker、所需 secret 名称及 D1 Time Travel 可用性。
4. 作业把**发布前 Worker 版本 ID**和**迁移前 D1 bookmark**写入本次 Actions 的 Job summary，列出待应用的远端迁移，然后运行 `wrangler d1 migrations apply DB --remote`。Wrangler 在迁移时也会自动捕获备份；工作流随后核对远端 `mindmaps` 表存在。
5. 迁移通过后才运行 `wrangler deploy`，从成功输出中记录唯一的 `Current Version ID`。部署后自动检查生产首页、构建的 JS 静态资源、游客会话、登录 challenge 与未授权导图访问，然后核对最新 deployment 只把 100% 流量分配给该新版本，且该版本的 `workers/tag` 等于本次完整提交 SHA。仅当查询仍显示发布前的单一 100% 版本或空列表时，才每隔 5 秒只读重查，最多 7 次；意外版本、分流、错误提交、格式错误或查询失败会直接使工作流失败。绿色工作流表示这些自动检查通过；真实 Google 登录和跨设备导图同步仍须按第 1 步的验收清单在生产域名人工复核。

版本核验的目标和最后一次观察保存在 Actions artifact `deployment-verification-<run_id>-<attempt>`，保留七天。它只包含允许公开的账号/Worker 标识、提交 SHA、版本 ID、时间戳、流量比例和核验状态；不会上传整个恢复目录、原始 Wrangler 输出、Secret 信息或 D1 bookmark。恢复点仍按第 4 步记录在 Job summary。

PR 本身不发布。引入实时协作快照时，必须在部署新 Worker 前应用 `0013_live_checkpoints.sql`。它只扩展表结构，不重写既有导图；首位编辑者按当前版本注册快照，不产生新内容版本。回退 Worker 时保留新增列和快照表，不要盲目回退 D1。旧 Worker 若保存较新版本，不匹配该版本的快照不会被新 Worker 读取。见 [编辑器恢复说明](RECOVERY_RUNBOOK.md#live-editor-recovery)。

工作区、检索和评论版本修复依赖增量迁移 `0032_index_and_review_revisions.sql`，须在部署新版 Worker 前成功应用。迁移为 `mindmaps` 增加索引进度、尝试时间、评论变更序号及配套索引和触发器，不重写导图正文、历史或原搜索结果。既有图从待核对状态开始，保存时或定时维护时逐步校验；每轮维护最多处理 20 张，失败的图轮到队尾重试。`knowledge_reconciliation_incomplete` 只记录本轮失败数、修复数、剩余数和最早待核对图的更新时间；后者不是失败开始时间。积压长期不降时检查维护日志和存储可读性，不要清空索引或删除原图。回退至前版 Worker 时保留新增结构；旧版保存会推进正文版本，新版再次启用后可以识别落后索引。

`0033_r2_object_cleanup.sql` 是增量迁移：新增 `content_r2_cleanup`、索引和触发器，不扫描或改写旧正文。**当前生产配置没有 `CONTENT_BUCKET`，此次迁移不会启用 R2 或迁移生产对象。** 仅使用 D1 的环境可以先迁移后发布，回退 Worker 时保留新增结构。若其他环境已经启用 R2，先暂停旧版写入与定时维护并等在途作业退出，核对数据库恢复点、桶的备份和保留窗口，再迁移、部署并验证后恢复写入。不要让按 SHA 直接覆盖或删除对象的旧 Worker 与新版本混跑；有新代对象时优先向前修复，不能直接移除桶绑定或回滚到旧协议。

- 逻辑指针仍为 `blob:<sha256>`。新版用独立物理键上传，发布时在 D1 事务内消费登记；旧 SHA 键和旧 KV 记录仍可读。删除或换代时原子登记旧键，外部删除成功且 D1 确认后才计入 `deletedOrphanR2Blobs`。这是确认的任务数，不是已释放字节或此前存在的对象数。
- 未发布或中断的上传、未确认的清理租约一小时后可被后续维护认领。定时维护每轮最多处理 200 个到期键；桶删除失败记录 `content_r2_cleanup_pending` 和 `failedR2Deletes`，不丢弃任务。未绑定桶时不清理 R2 元数据或队列。可只读查询 `SELECT phase, COUNT(*), MIN(due_ms) FROM content_r2_cleanup GROUP BY phase;`，若过期任务持续累积，核查定时执行、桶绑定和操作失败，不要清表或按摘要手动删对象。
- 启用 R2 前需在隔离环境演练：旧图和新图跨会话重开，验证图片、历史、模板、共享内容和公开快照；模拟并发保存、清理失败重试及 D1 回退后按代次恢复对象。**D1 Time Travel 不恢复桶内对象**，须单独保留与 D1 恢复窗口匹配的对象副本和映射，恢复时暂停写入和清理，在对账完成后才恢复维护。

> **本地脚本边界说明**：`apps/web/package.json` 的 `deploy` 脚本已禁用直接本地 `wrangler deploy`，仅用于消除误操作入口，**不等于撤销已持有者的 Cloudflare 访问权限**。常规发布必须通过 GitHub Actions 的 `Deploy production` 工作流执行；经批准的应急回滚与数据恢复仍按下方「失败与回退」流程在受信任终端操作。

## 失败与回退

从失败的 Actions Job summary 读取发布前 Worker 版本和 D1 bookmark。先确定失败发生在远端迁移前、迁移后还是 Worker 部署后；迁移成功后即使部署失败，数据库也可能已变更，不要盲目重复发布。

- **Analytics Engine 未启用（`10089: You need to enable Analytics Engine`）：**按[账号一次性配置](#cloudflare-账号一次性配置)在目标账号启用服务。该错误可能发生在 D1 迁移成功后的 Worker 部署阶段；先核对失败作业的迁移结果、发布前 Worker 版本和 D1 bookmark，再通过既有 **Deploy production** 工作流重试，保留 `main`/SHA 复核与部署后健康检查。
- **Worker 上传成功但版本确认失败：**这不表示已经回滚。检查 Job summary 的失败阶段和版本核验记录，以及上述 artifact 中的目标版本、最后观察到的版本/流量/提交与失败原因。只有持续观察到发布前版本或空列表才可能是可见性延迟；分流、意外版本或错误提交需要先核对实际生产状态。检查本次迁移是否已应用及恢复点是否有效后，再决定通过既有工作流重试或按下述流程恢复；不要跳过版本确认，也不要仅凭首页可访问判断发布完成。
- **仅 Worker 版本有问题，且旧版本兼容当前 D1 结构时：**在受信任的终端用目标账号的 API Token 登录，进入 `apps/web`，运行 `pnpm exec wrangler rollback <PREVIOUS_WORKER_VERSION> --name loomind`，然后复核首页、登录及导图读写。Token 通过受保护的环境变量提供，不写在命令行。
- **迁移破坏了数据或旧 Worker 依赖已删除的表时：**先制定 Worker 与 D1 的配套恢复顺序，再由有权限的操作员确认后运行 `pnpm exec wrangler d1 time-travel restore DB --bookmark <D1_BOOKMARK>`。D1 Time Travel 恢复会原地覆盖 bookmark 之后的写入并中断进行中的查询；不要把代码回滚当成数据回滚。当前 Workers Free 计划的 Time Travel 窗口是 7 天，bookmark 必须在有效期内。
- **恢复后：**重新检查生产域名与真实登录、导图保存/重开，并记录新的部署和数据库状态。Cloudflare Worker 回滚的传播和静态资源版本可能短暂不一致。

当前 `0002_mindmaps.sql` 会把旧 `account_drafts` 数据复制到 `mindmaps`，`0003_remove_account_drafts.sql` 会删除旧表。若这两项在某次发布中仍待应用，审批前应特别核对旧 Worker 是否能继续使用迁移后的表结构。

`0010_mindmap_document_blocks.sql` 是增量迁移，不重写既有快照。以实际工作流为准：当前 `deploy-production.yml` 也监听 `main` push，应在合并前确认发布批准、D1 bookmark 和回退版本。发布后验证旧图、超过 1 MiB 的带图导图及其历史版都能跨会话打开。一旦已有分块快照，不要回滚到只认识内联 JSON 的 Worker；优先向前修复，或发布保留分块读取能力的修复版。不要删除分块表或为代码回滚而直接恢复整库。

`0011_public_view_links.sql` 仅增加可为空的授权列，旧图默认不公开。发布后用无敏感内容的测试图验证匿名只读、查看新版和撤销链接（已打开的页面也应停止读取），并确认正式成员仍可查看。回退 Worker 不会清除已保存的授权；如需永久停用某链接，请由所有者显式撤销。

合并上述存储和协作变更时，用超过 1 MiB 的含图测试文档再走一次评审：受邀查看者能看图和原文并在被允许后评论，匿名读者只见图文，不见讨论；撤销链接后旧页面不能再取得新版，已加入的成员仍能重新打开导图和讨论。不要用真实的保密资料做匿名分享验收。

`0012_node_reviews.sql` 新增独立的讨论表和默认关闭的查看者评论权限，不重写已有导图。验收时用已受邀的查看者确认默认只读；由所有者开启后留言，再用未登录和未获邀请的身份确认评论不可见。回滚到上一版应用不需要删除评论表或恢复整库。

团队模板迁移 `0014_workspace_templates.sql` 只新增模板快照及图片分块表，不改写已有导图。发布后，使用测试工作空间验证一名编辑者保存模板、另一名成员创建并修改独立副本。回退到支持分块但不支持模板的 Worker 会暂时隐藏模板；不要删除模板表。已有副本是普通工作空间导图。

存储与性能重构迁移 `0027_storage_perf_and_reliability.sql` 新增内容寻址压缩存储表 `content_blobs` / `content_blob_refs`、外置内容 Trigram FTS5 触发器索引、覆盖/部分索引、关系化评论 `@提及` 表 `mindmap_review_mentions` 与幂等键表 `idempotency_keys`，并保留对既有内联 JSON 与分块导图的完全只读兼容。Worker 同时配置了每日 `03:00 UTC` Cron Trigger（自动清理超 30 天回收站、过期邀请、撤销密钥、超 90 天历史配额、孤儿块，并补齐漏索引导图）。

### 可选边缘加速绑定

Worker 已通过可选环境绑定预留以下生产加速通道，未绑定时自动以 D1 压缩存储安全运行；按以下步骤启用（注意：`wrangler deploy` 以 `apps/web/wrangler.jsonc` 为准同步绑定，请勿仅在 Dashboard 手工添加绑定）：

1. **R2 对象存储与每日元数据导出（`CONTENT_BUCKET`，先满足上述 `0033` 恢复条件）**：
   - 在 Cloudflare Dashboard → **R2 Object Storage** 创建桶（建议命名 `loomind-content`）；
   - 在 `apps/web/wrangler.jsonc` 中添加绑定并合并发布：
     ```jsonc
     "r2_buckets": [
       { "binding": "CONTENT_BUCKET", "bucket_name": "loomind-content" }
     ]
     ```
   - 绑定后，内容块会按实际编码（原始或 gzip）存入 R2，D1 保留指针、对象键、编码和引用关系。每日维护最多将 50 个 D1 内容块迁入 R2，并尝试写入 `backups/daily/YYYY-MM-DD/metadata.ndjson.gz`。
   - 这份文件只导出 7 张表的部分列，每表最多 100 页、每页 500 行，可能包含内容指针而不含对象、映射或引用。核对结束记录 `loomind-logical-backup-end` 和 `truncatedTables`；触及上限时按可能不完整处理。即使没有截断，也不能视为独立可恢复的整库备份或异地灾备。
2. **D1 全球读副本（Read Replication）**：
   - Worker 与前端已全链路接入 D1 Sessions API（`X-Loomind-DB-Bookmark` 因果书签）。在 Cloudflare Dashboard → **D1 → `loomind` → Settings** 开启 **Read Replication** 即可立即生效（数据库级开关，不受 `wrangler deploy` 影响）。
3. **Workers KV 公开链接边缘鉴权（`PUBLIC_LINKS_KV`，可选）**：
   - 在 Cloudflare Dashboard → **Workers KV** 创建命名空间，并在 `apps/web/wrangler.jsonc` 添加 `kv_namespaces` 绑定（`binding: "PUBLIC_LINKS_KV"`）后，公开分享链接的授权验证与撤销在边缘完成，结合 `CONTENT_BUCKET` 可实现公开访问 **0 次 D1 查询**。

参考：[D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/)、[D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)、[Worker 回滚](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)、[Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)。
