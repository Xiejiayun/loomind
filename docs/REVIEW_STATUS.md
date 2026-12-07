# 历史评审状态索引

本页的 2026-11-26 至 2026-11-28 历史条目于 2026-11-30 以已合并的 `1073aa1` 为源码核对基线；它不是本轮十项优化的最终整合提交。历史评审记录描述当时的代码，不能直接当作当前待办清单。本轮实现、合并和验证状态单独记录在下方，后续以各自 PR 的实际提交与检查结果为准。

## 2026-11-26：八项实施计划

[原计划](OPTIMIZATION_PLAN_2026-11-26.md) 的 T1–T8 均已有独立合并记录；保留原文的证据、风险和验收语境，不把旧版行号视为当前定位。

| 项目 | 已合并的实现 | 当前入口与回归证据 |
| --- | --- | --- |
| T8 Web 测试类型检查 | [#34](https://github.com/Xiejiayun/loomind/pull/34) | [web scripts](../apps/web/package.json)、[test tsconfig](../apps/web/test/tsconfig.json) |
| T3 富文本输入契约 | [#35](https://github.com/Xiejiayun/loomind/pull/35) | [TopicEditor](../packages/editor/src/canvas/TopicEditor.tsx)、[core tests](../packages/core/test/) |
| T1 本地草稿隔离、CAS、恢复 | [#36](https://github.com/Xiejiayun/loomind/pull/36) | [draft storage](../apps/web/src/drafts/)、[workspace tests](../apps/web/test/workspace.test.ts) |
| T2 概要移动及引用完整性 | [#37](https://github.com/Xiejiayun/loomind/pull/37) | [reducer](../packages/core/src/store/reducer.ts)、[core tests](../packages/core/test/) |
| T5 XMind 导入导出契约 | [#38](https://github.com/Xiejiayun/loomind/pull/38) | [codec](../packages/core/src/io/xmind.ts)、[tests](../packages/core/test/xmind.test.ts) |
| T6 OPML 多顶层导入 | [#39](https://github.com/Xiejiayun/loomind/pull/39) | [codec](../packages/core/src/io/opml.ts)、[tests](../packages/core/test/opml.test.ts) |
| T4 图片 MIME 与无引用资源清理 | [#40](https://github.com/Xiejiayun/loomind/pull/40) | [image utilities](../packages/editor/src/canvas/image-utils.ts)、[reducer](../packages/core/src/store/reducer.ts) |
| T7 发布入口和文档一致性 | [#41](https://github.com/Xiejiayun/loomind/pull/41) | [web deploy guard](../apps/web/package.json)、[release runbook](DEPLOYMENT.md) |

XMind 自动 codec 往返测试不等于原生 XMind 客户端验证；本地 D1、浏览器夹具也不等于生产服务验证。原计划中延期、需产品决定的条目未因此自动完成。

## 2026-11-27：协作与持久化评审

本地 `CODE_REVIEW_2026-11-27.md` 草稿未包含在上述 main 基线；以下对照其具体线索核实当前代码，不复制或覆盖草稿。

- **共同 Loro 基线、增量帧和拉取水位：已有后续实现。** [344f861](https://github.com/Xiejiayun/loomind/commit/344f861) 持久化共享历史、逐帧合并更新，并区分推送确认和拉取 cursor；后续 [#104](https://github.com/Xiejiayun/loomind/pull/104) 保留重生成和恢复后的分支身份。检查 [collab transport](../apps/web/src/drafts/collab.ts)、[Loro adapter](../packages/core/src/store/loro-adapter.ts)、[Loro tests](../packages/core/test/loro.test.ts) 和 [browser collaboration flows](../apps/web/e2e/)。不能继续沿用“每次从 JSON 建独立树”的旧结论。
- **云端当前版本与历史写入：已有原子路径。** [527424c](https://github.com/Xiejiayun/loomind/commit/527424cbc804a17cf16478114898a878fa19ef86)（[#89](https://github.com/Xiejiayun/loomind/pull/89)） 引入分块快照；当前 [drafts handler](../apps/web/worker/drafts.ts) 在同一 D1 batch 中按 save token 更新正文、checkpoint 和历史。对应 [Worker tests](../apps/web/test/worker.test.ts) 覆盖本地数据库边界；这不是对生产故障恢复的实测承诺。
- **协作改名和轮询性能：旧数值已不代表当前实现。** [#76](https://github.com/Xiejiayun/loomind/pull/76) 对标题执行局部 Loro 更新；[现有基准](../packages/core/test/loro-rename.bench.ts) 可重新测量。轮询的可见性检查已使用 `SELECT 1`，见 [实测报告](COLLAB_POLL_PERFORMANCE.md)。旧评审的 1,001 / 3,001 节点耗时仅保留为历史基线，不能当作当前耗时或线上增益。

## 2026-11-28：产品机会评审

本地 `MINDMAP_PRODUCT_OPPORTUNITIES_2026-11-28.md` 草稿未包含在上述 main 基线；已落地功能和产品提案应分别判断。

- **完整模板目录与样例/自有内容区分：已落地。** [#89](https://github.com/Xiejiayun/loomind/pull/89) 合入完整 starter catalog 和独立团队模板副本（旧 `/app/create` 入口后续已合并入首页工作台）；见 [WorkspaceApp](../apps/web/src/WorkspaceApp.tsx)、[TemplatePickerDialog](../apps/web/src/TemplatePickerDialog.tsx)、[模板浏览器测试](../apps/web/e2e/template-catalog.spec.ts) 与 README 的创建语义。目录项数以当前代码为准。
- **SVG 缩略图：部分旧缺口已覆盖，普通导出仍有边界。** [#111](https://github.com/Xiejiayun/loomind/pull/111) 的缩略图支持主题形状、副标题、自动换行和共享图片。当前 [serializer](../packages/core/src/io/svg-serializer.ts) 仅在 `thumbnailSize` 模式嵌入图片；[IO tests](../packages/core/test/io.test.ts) 明确断言普通 SVG 不嵌入图片。主题的 `labels` 标签未在此 serializer 输出，因此不能将“所有导出内容保真”标为完成。
- **多候选布局、自定义讲述顺序和品牌平台：仍属产品提案。** 它们不因本轮修复而变成已实现需求。需要明确使用场景和验收后再单独排期；不通过无关组件拆分替代产品决策。

## 2026-12-01：本轮十项优化的实现与验证

下表记录截至 2026-12-01（Asia/Shanghai）准备此文档补充时的实际状态；P1–P9 及 P7 的补充修复已合并，P1–P8 的生产发布检查通过；P9 发布和 P10 本次变更的最终结果以对应 GitHub 记录为准。本地测试通过、PR 合并和生产验证是不同状态，不能相互替代。

| 优先级 | PR／合并状态 | 实现与验证范围 |
| --- | --- | --- |
| P1 SSE 分帧 | [#122](https://github.com/Xiejiayun/loomind/pull/122)，已合并，生产发布检查通过 | 按完整 SSE 行与空行处理任意网络分块，保留跨块 UTF-8、CR/LF/CRLF 和多行 data；Free/Pro 解析、逐字节切分、截断与传输失败用例通过。模型响应来自受控夹具。 |
| P2 导出反馈与分页 | [#123](https://github.com/Xiejiayun/loomind/pull/123)，已合并，生产发布检查通过 | 导出统一进度、错误与重试；限制 PNG 输出位图尺寸并释放失败资源；PPTX 目录每页六项，沿用当前工作表主题与文件名。保留 main 的中文 PDF 字体修复。相关类型、单测、构建和双引擎浏览器验证覆盖实际 PNG、13 节 PPTX 坐标、可检索中文 PDF、失败重试及安装包消费。PNG 输出预算不等于总内存上限。 |
| P3 首页加载 | [#125](https://github.com/Xiejiayun/loomind/pull/125)，已合并，生产发布检查通过 | 公开首页立即展示并在后台检查会话；失败可重试，已登录用户仍跳转，受保护路由仍等待认证。类型、构建及 Chromium/WebKit 的慢响应、失败、重试、跳转和进入编辑器流程通过。 |
| P4 本地读取与缩略图 | [#126](https://github.com/Xiejiayun/loomind/pull/126)，已合并，生产发布检查通过 | 用精确读取和限定 owner/map 的游标避免扫描无关记录；增加有容量限制的 Blob 缓存并明确 URL 生命周期，共享预览仍重新检查权限；修复重新打开导图后的原生光标位置。存储、缓存、编辑、恢复和安装包验证通过。真实 Chromium 中 500 张图、1,504 条记录、45 对样本的目标图读取中位数为 211.8 → 2.4 ms；游标访问为 1,504 → 6 条，另有 2 次精确 getAll。该结果限于共享 Windows 主机的热缓存读取，不代表整页或生产提速。 |
| P5 AI 生命周期 | [#127](https://github.com/Xiejiayun/loomind/pull/127)，已合并，生产发布检查通过 | 首个有效文本限时 60 秒、模型请求限时 180 秒；约束帧、响应体、累计文本与输出；断开时取消上游读取，Pro fallback 共用期限。未完成生成统一尽力退款，完成输出保留扣费，前端刷新额度。受控时钟、模型夹具、本地 D1、类型、构建及双引擎 AI 流程已验证；真实托管推理取消与供应商账单未验证。见 [AI_STREAM_LIMITS.md](AI_STREAM_LIMITS.md)。 |
| P6 几何与快照复用 | [#128](https://github.com/Xiejiayun/loomind/pull/128)，已合并，生产发布检查通过 | 在不可变编辑器状态边界复用未变化的几何，同时渲染当前内容；每个适配器版本复用一份快照，本地恢复获得独立副本。自定义布局插件时禁用复用，同 ID 的 palette／skeleton 定义变化也触发失效。25 项几何缓存、4 项快照测试及相关类型、构建、浏览器编辑／协作／离线恢复验证通过。同 PR 补充修复 Escape 取消拖动后的迟到 click 误折叠 workspace；旧版 Chromium/WebKit 均复现失败，修复后 27 次浏览器验证通过，原有断言保留。证据是失效条件、调用次数和隔离性，不是延迟提速百分比。 |
| P7 大文件导入 | [#129](https://github.com/Xiejiayun/loomind/pull/129) 与补充修复 [#131](https://github.com/Xiejiayun/loomind/pull/131) 均已合并；#131 生产发布检查通过 | 读取完整本地 PDF／文本，提供进度和有界分页预览；移除、关闭或卸载时取消排队及进行中的读取，并忽略迟到结果。源内容／附件测试、类型、构建及本地 16 项 Chromium/WebKit 检查通过，包含实际超过 16 MiB、101 页 PDF 和末页内容保留。#131 进一步取消粘贴框软换行、仅在展开时挂载预览正文，保留显式换行和完整内容；18 项双引擎回归及完整 CI 通过，解决 #129 发布前重复 CI 的大文本超时。性能实测和主动展开边界见下方记录。 |
| P8 演示与可访问性 | [#130](https://github.com/Xiejiayun/loomind/pull/130)，完整 CI 通过，已合并；生产发布检查通过 | 演示共用保留剩余时间的可暂停时钟，隐藏页面时暂停；修复最终截止点已过但回调未交付时暂停／恢复永久卡住的竞态。减少动态效果偏好默认显示完整静态场景，恢复画布外浏览器缩放并保留画布内部手势。12 项单测、相关类型、构建、16 项新增和 10 项相关双引擎场景通过；上述竞态的旧版单测与双引擎回归均能失败。页面隐藏和捏合测试使用事件／合成手势，不代表实体 iOS 后台或触控行为。 |
| P9 可观测性与基准 | [#132](https://github.com/Xiejiayun/loomind/pull/132)，完整 CI 通过，已合并；[生产发布记录](https://github.com/Xiejiayun/loomind/actions/runs/46460244728) | API／AI 共用一次 10% 抽样决定与固定版本字段，区分响应创建、首个有效文本和生成完成；仅写允许的维度，指标失败不影响业务。为避免请求路径中的邀请凭据进入日志，关闭自动日志和 traces。当前 PR 提交 `6565550b0c7e0ff17f13709afb7928db6d182aae` 的本地 110 项定向测试、全量类型检查、Vite 构建、Wrangler dry-run 和 Node 22 编辑器基准通过。按项目脚本重新生成 Worker 类型后仅有文件尾换行差异，保留仓库格式。生产 Analytics Engine ingestion／查询准确性未验证；抽样数据不能作为审计或账单。Node 基准不覆盖 DOM、React、图片、IndexedDB 或网络。见 [OBSERVABILITY.md](OBSERVABILITY.md)、[PERFORMANCE.md](PERFORMANCE.md)。 |
| P10 工程约定与 CI | 本次变更，最终状态以对应 PR 的 GitHub 检查为准 | 增加受生命周期守卫保护的 `build:ci`，减少重复类型检查／SDK 打包构建，保留完整质量门槛、公共命令和发布控制。基于 P9 合并提交的正式分支在 Node 22.23.5 下通过冻结安装、全量类型检查、384 项 Vitest、14 项脚本测试、公共构建、新 CI 构建、刚打包 SDK 的外部消费（含中文 PDF）及 Actionlint；完整浏览器检查由本 PR 的 CI 执行。应用依赖锁数据未变，仅增加 pnpm 管理器元数据。早期 Node 22／26 对照、Node 24 未额外验证等范围见 [ENGINEERING_VALIDATION.md](ENGINEERING_VALIDATION.md)，本地诊断耗时不代表 GitHub CI 提速比例。 |

**P7 大文本超时的解决与边界：** #129 的 [PR CI 46441739200](https://github.com/Xiejiayun/loomind/actions/runs/46441739200) 通过，但合并后的 [发布 run 46444221241](https://github.com/Xiejiayun/loomind/actions/runs/46444221241) 在部署前复用 CI 中出现 165 通过、1 失败，未执行部署。失败 trace 显示首次向 textarea 填入 380,000 个 UTF-16 code units 耗时约 27.9 秒，随后第二次替换触及测试的 30 秒总预算；P8 的早期 [CI 46444676446](https://github.com/Xiejiayun/loomind/actions/runs/46444676446) 也在同一用例失败。补充修复 #131 将粘贴框设为 `wrap="off"`，长行水平滚动，并将收起的预览正文改为按需挂载。相同本地主机、文本规模及 trace 设置的输入对照为 **16.625 → 0.386 秒**；这组诊断计时不能与 GitHub runner 的 27.9 秒直接比较，也不是跨设备提速承诺。主动展开同样规模的单段正文仍需完整排版，本地约 **10.97 秒**，没有通过截断正文消除这一边界。

#131 的 [CI 46450897527](https://github.com/Xiejiayun/loomind/actions/runs/46450897527) 通过，合并提交为 `b526e55cd647e235f451a8e1bbbc8f8d6422bf7d`；[部署 46453194661](https://github.com/Xiejiayun/loomind/actions/runs/46453194661) 也通过，包含 production smoke 与已激活版本确认。此前 #129 的发布前失败已由该跟进解决。P8 的 [CI 46453333613](https://github.com/Xiejiayun/loomind/actions/runs/46453333613) 通过，合并提交为 `fa23cbe50ea8c50a1367ef676047e199d424ba1f`；[部署 46456239925](https://github.com/Xiejiayun/loomind/actions/runs/46456239925) 通过，包含生产冒烟与已激活版本确认。P9 的 [CI 46456981219](https://github.com/Xiejiayun/loomind/actions/runs/46456981219) 通过，合并提交为 `b454531a047abf1d4cd3d8cb4dc0c84d08671c87`；发布与生产健康结果见[生产发布记录 46460244728](https://github.com/Xiejiayun/loomind/actions/runs/46460244728)。

组合预检另有独立记录，不能当作每个 PR 都执行了同一套完整检查：早期组合通过 166 项完整浏览器测试；后续准备组合曾通过 378 项单测、14 项脚本测试和 38 项定向浏览器测试。最新组合准备提交 `bc7f6b22ac266a2f6b168658f661bf53b95327d5` 在 Node 22.23.5 下通过冻结安装、全量类型检查、384 项 Vitest、14 项脚本测试、Actionlint、`build:ci` 和新生成 tarball 的工作区外消费者验证，包含中文 PDF；另完成三次无界面编辑器基准。该组合不是最终 main，也不替代逐项 PR 的实际 CI。详见 [工程验证记录](ENGINEERING_VALIDATION.md)。原生 XMind、实体 iOS／真实 IME、生产故障恢复和全部导出格式保真，均未因这些验证而自动得到证明。

## 后续候选与已消除热点

将局部布局移入 Worker、增加服务端预览接口，以及按行为拆分大型组件，仍需独立测量、接口设计和验收。编辑器初始同步路径的全量 canonical JSON 比对热点已由当前 main 消除，不再作为本轮未完成项；持久化与冲突对账等路径仍使用 canonical JSON，不能据此宣称全项目已消除序列化成本。本轮也未改变前述普通 SVG 的图片／标签保真边界。历史报告中的探索性建议不因工程版本／CI 清理而自动完成。
