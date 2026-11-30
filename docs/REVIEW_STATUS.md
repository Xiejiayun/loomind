# 历史评审状态索引

本页于 2026-11-30 以已合并的 `1073aa1` 为源码核对基线。历史评审记录描述当时的代码，不能直接当作当前待办清单；下面只链接已经合并的改动。后续优先级修复应以各自 PR 和验证记录为准。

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

- **完整模板目录与样例/自有内容区分：已落地。** [#89](https://github.com/Xiejiayun/loomind/pull/89) 合入完整 starter catalog 和独立团队模板副本；见 [CreateView](../apps/web/src/CreateView.tsx)、[模板浏览器测试](../apps/web/e2e/template-catalog.spec.ts) 与 README 的创建语义。目录项数以当前代码为准。
- **SVG 缩略图：部分旧缺口已覆盖，普通导出仍有边界。** [#111](https://github.com/Xiejiayun/loomind/pull/111) 的缩略图支持主题形状、副标题、自动换行和共享图片。当前 [serializer](../packages/core/src/io/svg-serializer.ts) 仅在 `thumbnailSize` 模式嵌入图片；[IO tests](../packages/core/test/io.test.ts) 明确断言普通 SVG 不嵌入图片。主题的 `labels` 标签未在此 serializer 输出，因此不能将“所有导出内容保真”标为完成。
- **多候选布局、自定义讲述顺序和品牌平台：仍属产品提案。** 它们不因本轮修复而变成已实现需求。需要明确使用场景和验收后再单独排期；不通过无关组件拆分替代产品决策。

## 2026-11-30：后续候选与实施边界

按行为拆分大型组件、将局部布局移入 Worker、增加服务端预览接口等仍是后续候选，需要独立的测量、接口设计和验收。本轮可验收改进以逐项 PR 的实现与验证记录为准；历史报告中的探索性建议不因工程版本/CI 清理而自动完成。
