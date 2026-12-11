# Loomind 项目质量审计：建图准确性、搜索、配图、生成与性能

## 主分支复核：`main @ edd0b77`

**现在应优先处理模型终态、硬约束和静默裁剪，其次补齐证据与图片的来源验证及导出保真。** 后文第 1–11 节保留 [原始基线 `a1442f7`](https://github.com/Xiejiayun/loomind/tree/a1442f7fe867146eb0de5572958d4c24573ed6a9) 的 14 项发现、13 个探针和三轮性能数据。源码链接固定到原始提交，量化结果和路线图属于历史快照，并非对 `edd0b77` 的重新测量。

| 问题 | 主分支上的复核结论 |
| --- | --- |
| Q01、Q02：失败终态与硬约束 | **仍需处理。** [主模型流](../apps/web/worker/ai-providers.ts#L2382)仍只提取文本，最终使用宽松解析；[收尾](../apps/web/worker/ai-providers.ts#L1945)仍不以质检是否通过决定成功。[#243](https://github.com/Xiejiayun/loomind/pull/243) 已把深度、具体性等纳入[扣分](../packages/ai/src/quality.ts#L844)，旧版「浅图 100 分」不再是现行结果。 |
| Q03：引用 | **部分修复。** [#244](https://github.com/Xiejiayun/loomind/pull/244) 要求[规范化 URL 精确匹配](../packages/ai/src/quality.ts#L111)，首页不能再授权未检索的子路径；生成校验仍没有比对 quote 与原文，[编辑命令](../apps/web/worker/ai-providers.ts#L2054)仍需统一证据校验。 |
| Q04、Q05：图片来源与匹配 | **来源缺口仍在，旧的强制配图已修复。** [Grok 解析](../apps/web/worker/ai-search.ts#L1317)仍可接收模型正文里的图片。自 [#239](https://github.com/Xiejiayun/loomind/pull/239) 至 [#246](https://github.com/Xiejiayun/loomind/pull/246)，[建图匹配](../apps/web/worker/ai-providers.ts#L1190)改为按具体节点、标题或共享引用匹配，不再把无匹配图硬塞给根或分支；语义空结果仍允许有匹配证据的确定性补充。实际视觉相关率未实测。 |
| Q06：导出保真 | **部分修复。** [#244](https://github.com/Xiejiayun/loomind/pull/244) 已在[外链资产](../packages/ai/src/stream-patcher.ts#L72)保留 `sourceUrl/alt`，并改进演示媒体交付；导图 [PNG 导出](../packages/editor/src/canvas/export-raster.ts#L38)仍省略仅有远程 URL 的图，[保真报告](../packages/core/src/io/fidelity.ts#L64)仍把节点图片标为完整。 |
| Q07、Q08：预算与材料覆盖 | **仍有边界。** [生成清洗](../packages/ai/src/protocol.ts#L1023)仍限制节点总数与深度；[材料切段](../packages/ai/src/intent.ts#L998)已经先合并短片段，超过预算仍会采样。旧探针数字只对应原始快照。 |
| Q09、Q10：搜索策略与结果 | **部分修复。** [#244](https://github.com/Xiejiayun/loomind/pull/244) 将[澄清、骨架确认移到搜索之前](../apps/web/worker/ai.ts#L802)，支持带资料的 `Sources Only`；无资料时旧客户端 `off` 仍不覆盖必搜配置。[深度搜索](../apps/web/worker/ai-search.ts#L1706)已逐角度并行并报告覆盖缺口，也区分来源摘要类型和零可核验来源；来源权威、时效及事实支持仍不能仅靠排序或工具成功判定。 |
| Q11、Q12：性能 | **仍需按阶段测量。** 主模型前仍可等待[相关知识查询](../apps/web/worker/ai.ts#L906)，[整树预览](../apps/web/worker/ai-providers.ts#L1887)仍发送累计快照，[生成完成前](../apps/web/worker/ai-providers.ts#L1995)仍可等待配图。旧预算表不能直接用于当前版本：当前[语义配图尝试](../apps/web/worker/ai-providers.ts#L1458)为专用路由 10 秒、主模型 15 秒，各自受整体模型生命周期约束。 |
| Q13、Q14：评测与追问 | **评测缺口仍在，上下文已改善。** [Live 评测](../evals/ai-intent/run.mjs#L221)仍不要求成功终态。[#243](https://github.com/Xiejiayun/loomind/pull/243) 已补齐[任务元数据和有限的引用定位](../packages/ai/src/protocol.ts#L674)，但仍受上下文预算约束，也未携带完整引文。 |

复核执行了搜索、意图、额度和生成质量相关的 **5 个 Vitest 文件、92 项用例**，全部通过。它们覆盖上述已落地行为，不代表完成了生产模型、实际搜索结果或端到端延迟复测。有关多资料优先策略，以主分支的[产品愿景](LOOMIND_PRODUCT_VISION_AND_STRATEGY.md)为准。

## 1. 原始审计范围与证据边界

- **日期**：2026-12-11，Asia/Shanghai。
- **源码基线**：`a1442f7fe867146eb0de5572958d4c24573ed6a9`。
- **范围**：输入与意图、资料切段、Worker 网页/图片搜索、模型流式响应、导图清洗与落图、追问编辑、图片展示/导出、评测、可观测性及无界面编辑器性能。
- **方法**：当前源码追踪、现有定向回归、临时确定性复现、重新构建后的离线评测、连续三次性能基准。没有修改产品实现。
- **环境**：Windows `10.0.26300`，Intel Core Ultra 9 285H，Node `26.14.0`，pnpm `12.21.0`。Node 26 属于仓库支持范围，但不是 CI/部署默认的 Node 22。
- **工作区**：开始时已有一份未跟踪的产品愿景文档，未修改；基准的 `dirty=true` 包括该文件和审计临时文件，不能解释成产品源码变更。
- **未做**：真实供应商调用、生产日志/配置核验、线上搜索结果抽样、真实图片下载、移动设备性能、浏览器长任务与最终 PNG/PDF 像素比对、生产并发压测。**因此本文没有声称测出了生产准确率、搜索相关率或线上 P95。**
- **历史处理**：参考了[历史评审索引](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/docs/REVIEW_STATUS.md)和[12 月 7 日报告](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/docs/PRODUCT_QUALITY_AND_INTENT_ARCHITECTURE_2026-12-07.md)，但以下结论均重新对照当前代码，未直接继承旧问题清单。

证据标签：

| 标签 | 含义 |
| --- | --- |
| **复现** | 在本地受控输入下实际观察到该行为，不代表线上发生频率 |
| **代码确认** | 当前执行路径明确具有该行为/边界，但本次未做完整浏览器或生产复现 |
| **待测** | 有明确机制风险，尚不能给出真实影响率或耗时 |

优先级：**P1** 为直接影响核心结果可信度、完整性或交付一致性；**P2** 为重要质量、性能与治理改进。本次没有足够证据将问题判为必须立刻停服的 P0。

## 2. 执行摘要（原始基线）

### 2.1 最值得关注的发现

| ID | 优先级 | 问题 | 证据 |
| --- | --- | --- | --- |
| Q01 | P1 | 模型已返回失败事件，截断 JSON 仍可能被修补并当作成功导图交付 | 复现 |
| Q02 | P1 | 质量分不是验收门槛：硬约束不满足仍通过，甚至检查不通过也正常 `done` | 复现 |
| Q03 | P1 | 引用只验证部分 URL/ID 归属，未证明引文及事实受到来源支持；追问编辑存在另一套更弱路径 | 复现 |
| Q04 | P1 | Grok 文本中自述的图片 URL 可进入“已验证图片池”，不要求逐项对应工具结果 | 复现 |
| Q05 | P1 | 配图兜底强制挂图，即使图片和节点没有词汇交集；模型拒配也可能被兜底覆盖 | 复现 + 代码确认 |
| Q06 | P1 | AI 外链图在 PNG 路径被省略，导出保真报告却标为完整；SVG 也不等于离线嵌入图片 | 复现中间产物 + 代码确认 |
| Q07 | P1 | 生成结果超限后静默裁剪，前部深分支挤掉后部主分支 | 复现 |
| Q08 | P2 | 长资料是均匀抽样，不是全文理解；输入端缺少有效覆盖率契约 | 复现 |
| Q09 | P2 | 搜索由全局必搜开关决定，意图策略/`off` 不决定是否搜；澄清前也会先搜 | 代码确认 + 现有回归 |
| Q10 | P2 | 来源权威性、时效性、事实对应和多角度覆盖仍主要依赖启发式及模型自述 | 复现局部 + 代码确认 |
| Q11 | P2 | 首图/完成耗时被多阶段串联放大，图片渐进不等于完成阶段不等待 | 代码确认；线上耗时待测 |
| Q12 | P2 | 流式生成仍发送累计整图，节流降低常数但未消除重复解析/传输/落图 | 代码确认；端到端开销待测 |
| Q13 | P2 | 离线高分不证明最终结果正确；Live 评测可忽略失败事件，地图分不进入主要严格门禁 | 复现 + 代码确认 |
| Q14 | P2 | 追问上下文保留了任务状态和引用数量，却丢失部分执行字段与原始证据 | 代码确认 |

### 2.2 已经存在的能力，不应再当作缺失项

当前已经有：

- 意图分类、澄清/大纲确认、分场景 Prompt、持久化意图与后续转向建议，见[意图路由](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-intent-router.ts)、[生成 Prompt](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L391)。
- 丰富节点、9 种结构、备注/属性/引用/关系等生成字段，见[AI Schema](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/schema.ts)。
- 确定性质量检查和局部修复，见[质量模块](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/quality.ts)。
- GPT/Grok 搜索、图片渐进补充、跨帧 SSE 解析与上游取消/预算，见[搜索实现](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts)、[生命周期](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-lifecycle.ts)。
- 单次生成事务收口及受文档版本保护的撤销入口，见[生成收尾](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/actions.ts#L1364)、[撤销辅助逻辑](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/editor/src/chrome/ai-intent-helpers.ts#L60)。
- IndexedDB 聊天缓存，不再是旧报告所说的“仅同步 localStorage”，见[聊天存储](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/src/drafts/ai-chat.ts#L6)。
- 自适应协作轮询：有其他人时约 2 秒，私有单人场景约 30/60 秒，见[轮询调度](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/src/drafts/collab.ts#L496)。
- 93 条离线意图样本以及 Live/Judge 评测骨架，见[评测说明](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/evals/ai-intent/README.md)。

**不能继续直接使用“零意图层、零 Eval、无备注/引用字段、所有协作固定 2 秒轮询”等旧判断。**

## 3. 原始基线的执行链路

```text
用户主题 / 粘贴资料 / 当前导图
  -> 输入分类 + 最多 24 段资料
  -> 确定性意图路由 + 可选快速模型路由
  -> 全局必搜开启时：主网页搜索 + 可选并行媒体搜索
  -> 才返回澄清 / 大纲确认，或继续正式生成
  -> 相关知识查询
  -> 主模型 JSON 文本流
  -> 累计 JSON 解析 -> 整树 map_patch
  -> 客户端限量清洗 -> 即时修改画布
  -> 服务端质量检查/局部修复
  -> 可选反方补充
  -> 完整文本图 -> 等待尚未完成的图片搜索/匹配 -> 补图
  -> done
  -> 客户端再次质量检查、装饰、保存意图
  -> 聊天显示“导图已更新”
  -> 导出时按不同格式再次转换
```

关键错位：**结果已经展示、甚至被当作成功，完整性和事实支撑却没有成为最后的可执行验收条件。**

## 4. Mindmap 准确性与最终生成

### Q01. 失败的模型流可能被当作成功导图【P1 / 复现】

**证据**

- [主模型流读取](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1656)提取文本 delta，但没有像搜索链路那样验证 `response.failed`、`response.incomplete` 等终态。
- [宽松 JSON 解析](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L639)在最终解析时仍能补齐引号、括号。
- [生成收尾](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1262)取得对象、确认中心主题后，最终可以发送 `done`。

**复现**：上游先输出一个未闭合的 JSON，只有中心主题和第一个分支，再返回 `response.failed`。本地调用仍正常结束并发送 `done`，没有 `error`。

**影响**：用户可能得到“看起来成功但只生成了一部分”的图；Worker 的完成指标、按完成状态处理的额度语义也可能随之失真。这里确认的是主模型到 Worker 的边界，不是在否认客户端对应用层 `error` 的处理。

**建议**

1. 流式预览可以宽松解析；最终交付必须严格解析并验证供应商成功终态。
2. Responses 验证 completed/failed/incomplete；Chat Completions 验证 `finish_reason`，区分正常结束、长度截断和过滤终止。
3. 不完整结果保留为 `partial`，允许继续或撤销，不能直接宣称成功。

**验收**：失败事件、无终态 EOF、长度截断、合法完整 JSON 四类用例分别有明确且一致的最终状态。

### Q02. “有质量检查”不等于“质量不合格不会交付”【P1 / 复现】

[质量计分](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/quality.ts#L616)采用扣分规则，`passed = score >= 70 && missingConstraints.length <= 1`：

- 要求 6 个主分支、实际 3 个，仍得到 **90 分、passed=true**。
- 8 个节点、最大深度 1、没有具体细节，仍可得到 **100 分、passed=true**。`SHALLOW_DEPTH` 和 `LOW_CONCRETENESS` 是后续追加的提示，不进入主分数。
- 即便同时缺分支、必含项和任务而 `passed=false`，[服务端收尾](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1289)仍只使用修复结果，不用不通过状态阻止完成。本次实际观察到正常 `done`。
- [客户端](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/actions.ts#L1297)生成 `qualityReport`，但[聊天面板](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/editor/src/chrome/AiChatPanel.tsx#L526)的最终消息未保存/展示该报告；[可见步骤过滤](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/editor/src/chrome/ai-search-sources.ts#L39)还会隐藏内部 verify 步骤。

**含义**：当前分数更接近“若干格式/关键词检查分”，不是准确率、MECE、事实正确率或可执行性评分。长备注、任务标记、任意属性也会增加“具体性”信号，不能证明内容真的具体或正确。

**建议**：分开硬约束和软评分。硬约束不满足时最多一次有预算的定向修复，仍失败则显示“不完整及缺失项”；软指标用于建议，不应包装成可信度。对关键事实另做证据支持检查，而不是继续叠加标题正则。

### Q03. 引用可信度没有闭环，追问编辑也未复用同一防线【P1 / 复现】

存在三类不同缺口：

1. **URL 归属过宽**：[引用检查](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/quality.ts#L111)允许已知 URL 的同域子路径；若允许集合包含首页，则同源任意路径均可通过。复现中，只提供 `https://example.com/`，从未检索的 `/never-retrieved-report` 仍保留。
2. **引文内容未校验**：[资料引用检查](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/quality.ts#L428)拿到的是 passage ID 集合，不是原文内容。任意编造的 quote 只要匹配 `src-1`，仍可保留；还未验证节点事实是否由该段支持。
3. **修改路径不一致**：[非建图命令过滤](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1370)主要校验图片；[setProvenance](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/actions.ts#L725)及[新增节点来源](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/actions.ts#L551)直接应用引用。本地 `chat` 没有搜索结果，仍把未检索的 URL 原样发成 `commands`。

**建议**

- 将来源注册为不可伪造的应用侧 evidence ID，绑定规范 URL、段落、抓取时间、来源类型和内容摘要/哈希。
- URL 应精确对应检索记录或有明确重定向映射；首页不能授权全站内容。
- quote 从已保存原文截取/定位，或明确标为转述，而不是信任模型自报引文。
- 建图、追问、节点扩写、反方补充共用证据验证器；校验来源身份与校验事实支撑要分开。

**验收**：不存在的页面路径、原文不含的 quote、未知 source ID、追问新添的无证据事实都不会显示为“已证实”。

### Q07. 生成预算导致静默内容损失【P1 / 复现】

[客户端限制](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/protocol.ts#L505)为最多 120 节点、深度 6、每节点 12 个孩子；[清洗器](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/protocol.ts#L912)按深度优先遍历并直接截断。

**复现**：一个中心主题 + 12 个主分支 + 每分支 12 个叶节点，共 **157 节点**，清洗后剩 **120 节点、10 个主分支**。后两个主分支完全丢失，结果不携带 `truncated` 元信息。

这不是要求取消安全预算，而是预算没有进入“规划、输出、验收、提示”的同一契约。对于覆盖多个方案/阶段的图，丢失后部主分支比少几个细节更危险。

**建议**：生成前分配主分支/子节点预算，优先保留全部主干；清洗返回被删节点/字段数量及路径；终态明确区分完整、限量、部分结果；需要更深时分支续写，而非机械扩大上限。

### Q08. 长资料被抽样，不能等同于全文忠实萃取【P2 / 复现】

[资料切段](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/intent.ts#L885)默认每段最多 600 字符、最多 24 段，超过数量后在首中尾均匀采样。[聊天输入](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/editor/src/chrome/ai-intent-helpers.ts#L81)只额外保留短指令段或前 600 字符作为 prompt。

**复现**：60 段各带唯一编号、总长 **33,238 字符**的资料，只保留 **24 段、13,247 字符**。首尾覆盖改善了“尾部必丢”，但另外 36 段并没有被模型阅读。

此外，[Worker](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai.ts#L423)再次限定 24 段及每段 800 字符，[Prompt 拼装](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L567)再按序列化字符串的 24,000 字符切片。特别是携带较多元数据或转义字符时，仍可能截断结构化资料表示。

**影响**：某项关键例外、否定结论或责任约束位于未采样段落时，导图可能流畅但不忠实。当前 preview 的“段数”不足以表达原文覆盖程度。

**建议**：显式返回原文长度、有效覆盖率、遗漏段及压缩策略；忠实总结采用分块提取事实再聚合，或按用户目标检索原文。必须保留来源定位，不宜把任意切片 JSON 当完整资料。

### Q14. 追问时模型看不到足够的任务与证据信息【P2 / 代码确认】

[上下文打包](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/protocol.ts#L540)已经有选中分支、祖先、主干 ID 和截断提示，这是正确方向；但：

- `task` 仅传状态，没有完整 owner、dueDate、priority、progress 等信息。
- provenance 主要传 origin 和 citationsCount，没有完整来源 URL/quote。
- 备注只取前 280 字符；总上下文约 16,000 字符；[历史消息](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai.ts#L475)最多 6 条、正文每条 400 字符。

**风险场景**：“根据所有任务截止日期重新排期”“只保留有证据的结论”“比较两个分支来源是否冲突”。结构化字段存在于文档，却没有进入该请求的模型视野。

**建议**：按动作提供最小但语义完整的上下文：排期读取任务字段，查证读取证据，改样式无需大段正文；大型图采用按 topic ID 追加读取。保留现有限额和截断提示，不要无差别发送整个文档。

## 5. Web search 的结果质量

### Q09. 搜索策略与意图/用户选择没有形成统一契约【P2 / 代码确认】

[仓库部署配置](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/wrangler.jsonc#L22)设置 `PRO_WEB_SEARCH_REQUIRED=true`；[状态构造](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai.ts#L326)把搜索可用性直接等同于必搜开关。

[请求执行](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai.ts#L802)虽构造了 groundingPolicy，却只有全局 `webSearchRequired` 决定是否调用搜索。[搜索函数](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L1362)不接收 groundingPolicy，`researchMode` 只区分 deep 与非 deep：

- `off` 不会跳过必搜，[现有测试](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/test/ai-required-search.test.ts#L44)明确要求每次都搜索。
- `user_sources_only` 的资料归纳、图内修改、澄清/大纲确认，仍可能先付出搜索等待和供应商调用。
- 开关关闭时，该执行入口也没有“由 web_verify 自动触发搜索”的另一分支。
- 真实搜索失败会阻断这轮操作，即使用户只需要本地资料总结或图内排版。

这部分是当前[多模型配置说明](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/docs/MULTI_MODEL_SETUP.md#L11)写明的产品策略，不应伪装成偶发实现 bug；但它与意图层的 `none / user_sources_only / web_verify`、SDK 的 `off` 语义存在明显张力。

**建议**：先决定产品契约，再统一 UI、配置、路由和测试。推荐区分 `required / optional / off`：

- 强事实核验任务：搜索失败则提示缺证据，不用常识伪装联网结果。
- 私有资料/纯结构修改：默认不搜。
- 澄清/骨架确认：先返回互动，再按确认目标搜索。
- 若产品坚持所有轮次必搜，则删除或重命名具有误导性的关闭选项，并明确告知等待与依赖。

### Q10. “搜过”不等于“拿到了支持当前事实的证据”【P2 / 局部复现】

1. **官方标签是启发式，不是身份核验。** [分类器](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L504)会把 prompt 中显式域名直接标为 official；本地个人站点示例同样如此。域名/实体词匹配及 docs 路径也只是线索。
2. **排名不包含完整语义相关性和时效性。** [评分](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L538)用上游分数/顺序、来源类型加权、描述长度；[来源类型](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L127)未携带发布时间、有效版本、抓取时间或适用地域。官网旧版本也可能排得很高。
3. **snippet 可能是搜索模型自己写的回答。** [引用解析](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L677)缺少原始 snippet 时，截取模型回答附近文本。随后作为 description 输入生成模型，不能把它再当作独立抓取的原文证据。
4. **零引用也能表示正常搜完。** [现有测试](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/test/ai-required-search.test.ts#L81)接受 completed search、`sources=[]`、`usedWebSearch=true`、`degraded=false`。工具调用完成不等于证据覆盖充分。
5. **deep 的多角度查询依赖模型执行。** [搜索调度](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L1378)将查询拼成一段输入交给一次工具型模型请求；应用层没有逐角度覆盖率验收。不能仅凭 deep 开关证明三种角度都被研究。
6. **迟到的媒体/X 信息未必进入文本推理。** [渐进返回](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L1645)可以先把主搜结果交给主模型；[后续补充](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1117)主要匹配图片，不对迟到的文字证据重新综合。搜索面板展示某来源，不等于最终结论使用了它。

**建议**：区分“用户指定站点”“疑似官方”“官方已核验”；将原文摘录与模型研究摘要分字段；按问题类型检查版本/时间/地域和多角度覆盖；展示哪些关键结论没有证据。只有需要实时社区观点的任务才让迟到 X 文本触发二次综合。

## 6. Image search、配图与最终交付

### Q04. 图片“已验证”的含义过宽【P1 / 复现】

[Grok 解析](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L1036)确认至少完成一次工具调用后，[文本扫描](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L1164)会把回答中的 Markdown 图片及 JSON `images` 列表收进图片池。

**复现**：工具结果为空，只在模型回答中写入 `https://images.example.com/not-in-tool-results.jpg`，仍可进入 `images`。因此后续图片白名单校验能成立，但白名单本身没有证明 URL 来自工具结果。

[图片提取](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L956)还没有在这条路径验证 MIME、可解码性、真实像素尺寸或图像内容。公网 HTTPS 过滤有价值，但并不证明图片存在、清晰、相关或可用于当前导图。

**建议**：只有结构化工具返回/供应商正式图片注释可赋予 verified 身份；模型自述候选单独标记，不能直接升级。再按有界下载、MIME/尺寸、解码和相关性建立独立状态。不得把增加网络访问误当成零成本校验。

### Q05. 为保证“有图”而牺牲了“图对不对”【P1 / 复现】

[启发式配图](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L967)第一轮做标题/域名词汇交集；第二轮把剩余图片分配给中心主题和显眼主分支，不要求相关性分数。

**复现**：主题为 `Database transactions`，候选为 `Cat portrait`，没有 token 交集，图片仍被挂到中心主题。

[快速模型匹配](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1026)也有边界：

- 输入是最多 18 个节点及图片标题/域名，没有图片像素，并非视觉理解。
- 返回空 assignments 会转成 `null`，然后触发启发式兜底。模型明确判断“不应配图”和“调用失败”没有被区分。
- 非 chat 的节点动作还有[直接选择第一张图](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1417)的路径。

**建议**：空结果必须是合法成功结果；只对明确失败做可解释降级。为配图设置相关性最低门槛，无合格候选就不挂图。对于抽象主题，图标/示意图或无图往往优于不相关照片。

**验收**：无关猫图对数据库节点的自动挂载率为 0；模型返回空匹配时不反向强制配图；记录人工替换/删除图片比例。

### Q06. 画布看到了图片，不代表导出结果也保留图片【P1 / 复现中间产物】

[AI 资源创建](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/stream-patcher.ts#L70)保存的是 `externalUrl`、空 `dataBase64`、预设宽高，MIME 按扩展名推测。该路径没有把真实图片字节持久化进文档。

由此产生几种不同结果：

- **PNG：已确认路径丢图。** [PNG 导出](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/editor/src/canvas/export-raster.ts#L38)明确使用 `externalImages: "omit"`，没有再绘制外链图的回调步骤。本地生成同配置 SVG 中间产物，外链 URL 已消失；但[保真报告](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/core/src/io/fidelity.ts#L64)把所有节点图片计为 `full`、描述为已嵌入。
- **SVG：是外链引用，不是自包含。** [序列化器](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/core/src/io/svg-serializer.ts#L181)写入远程 `href`。离线打开、第三方防盗链或 URL 失效时不能保证图片仍在。
- **PDF：需独立实测。** [PDF 路径](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/editor/src/canvas/export-raster.ts#L97)交由 svg2pdf 处理外链资源，本次未证明真实远程图都能加载并嵌入。
- **画布失败被隐藏。** [TopicCard](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/editor/src/canvas/TopicCard.tsx#L480)加载错误时直接 `display:none`，没有在节点上留下明确失败/重试反馈。
- **归属信息未完整落入图片资产。** attachment 构造没有保存输入的 `sourceUrl/alt`；聊天搜索步骤可能仍保留信息，但独立图片资产没有自带完整来源/说明。

**建议**

1. 优先修正保真报告，区分内联图片与远程引用，避免输出成功但不完整。
2. 导出前在有界、可取消的流程中解析所需外链资源；无法嵌入时让用户选择重试或接受缺图导出。
3. 保存来源页、作者/许可字段（若供应商提供）、内容类型及真实尺寸；“已检索”不等于取得使用许可。
4. 图片错误显示占位和重试，不静默消失。

## 7. 性能：本地证据与真正需要优化的路径

### 7.1 无界面基准结果

运行仓库现有[编辑器基准](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/scripts/editor.perf.ts)，**连续三次、非并行**；每阶段 5 次预热、21 次计时样本。下表给出三次独立运行各自 p50/p95 的最小到最大值，**不是将 63 个样本合并后的百分位**。单位 ms，四舍五入至 3 位。

| 阶段 | 1,001 节点 p50 范围 | 1,001 节点 p95 范围 | 3,001 节点 p50 范围 | 3,001 节点 p95 范围 |
| --- | --- | --- | --- | --- |
| 单叶标题命令 | 0.017–0.020 | 0.040–0.111 | 0.013–0.014 | 0.016–0.024 |
| 单叶备注命令 | 0.014–0.021 | 0.025–0.069 | 0.011–0.012 | 0.012–0.014 |
| 分支折叠命令 | 0.013–0.016 | 0.015–0.043 | 0.012–0.013 | 0.013–0.027 |
| 全图布局准备 | 0.144–0.155 | 0.167–0.206 | 0.276–0.395 | 0.408–0.739 |
| 几何/路由/空间索引 | 1.497–1.761 | 2.819–3.268 | 4.297–4.895 | 6.990–8.845 |
| 元数据布局复用 | 0.008–0.012 | 0.021–0.038 | 0.004–0.005 | 0.006–0.029 |
| canonical JSON | 0.342–0.532 | 0.847–1.390 | 0.978–1.045 | 2.617–2.911 |
| Loro 快照导出 | 0.130–0.142 | 0.223–0.291 | 0.290–0.335 | 0.305–0.478 |
| 本地快照缓存复制 | 0.029–0.031 | 0.039–0.043 | 0.074–0.083 | 0.078–0.132 |

**解读**

- 本次没有观察到无界面核心引擎存在“普通 3,001 节点操作就必然卡死”的证据；不应把旧耗时当当前性能。
- 这不覆盖 React commit、DOM 字体测量、富文本、图片解码、浏览器主线程、IndexedDB、网络和导出总内存。不能从上述数字推出“始终 60fps”。
- 是共享 Windows 主机上的单一浅层夹具，未控制同机所有进程；不可外推为移动端 SLO，也不能拿它推算上线提速百分比。
- 几何构造仍是该夹具里较明显的单阶段成本，但现在没有证据要求先做 Worker 化或引擎重写。

### Q11. 搜索、生成与补图的时间预算并非一个端到端期限【P2 / 代码确认】

当前预算来自多层：

| 阶段 | 配置/边界 | 位置 |
| --- | --- | --- |
| 可选意图路由 | 4.5 秒 | [router](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-intent-router.ts#L697) |
| 主网页搜索 | GPT 路径 60 秒；Grok 路径 120 秒 | [搜索请求](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L1271) |
| 并行媒体搜索 | 最多 120 秒 | [搜索常量](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L13) |
| 相关知识查询 | 主模型前 await；该调用处没有独立超时包装 | [知识查询](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai.ts#L874) |
| 主模型生命周期 | 首文本 60 秒、整体 180 秒，从进入模型调用才开始 | [lifetime](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-lifecycle.ts#L81)、[调用入口](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1481) |
| 可选反方补充 | 9 秒，位于模型生命周期内 | [council](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L786) |
| 可选配图匹配 | 4.5 秒，位于模型生命周期内 | [matcher](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1037) |

**问题**

- 用户感知的首图耗时约为“路由 + 主搜 + 知识查询 + 模型开始输出有效树”，不等于模型 TTFT。
- 60 秒搜索预算与 180 秒模型预算可以串联；单看 `totalMs=180000` 不能解释成端到端 180 秒。按配置相加可形成约 244.5 秒的等待窗口，Grok 主搜则更长；这只是预算组合分析，不是实测或严格总上界。
- 渐进图片已避免一开始完全堵住文本，但[补图](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1312)仍在 `done` 前 await；“内容已完成”和“还在等图”未形成两个独立交付状态。
- [媒体失败](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-search.ts#L1541)可显示成“暂未找到合适图片”，无法区分真正零命中和服务失败。

**建议**：设置共同端到端 deadline 和阶段剩余预算；区分首次可用导图、文本完成、图片补充完成。图片可以在文本提交后独立完成，并允许取消/重试；必需搜索和可选搜索采用不同降级规则。

### Q12. 累计整树流式更新仍有重复工作【P2 / 代码确认】

[主模型消费](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1197)累积全部文本，每约 180ms 解析并序列化当前整棵树；payload 变化才发送。客户端每帧[清洗](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/actions.ts#L1150)并[对齐整树](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/packages/ai/src/stream-patcher.ts#L212)。

已做的优化需要认可：180ms 节流、重复 payload 去重、每次 reconciliation 一次性构建节点查找表、批量命令。不能继续描述成旧版每节点反复全图查找。

**剩余风险**：当每次都新增一点文本，累计解析和传输工作与各帧完整大小之和相关。生成越慢、备注越长、帧越多，放大越明显；节流降低常数，不改变累计全量模式。16 MiB SSE 总预算限制了最坏输出，却可能使长内容因重复快照耗尽预算，而不是最终 JSON 本身过大。

**建议顺序**

1. 先记录最终 JSON bytes、累计 SSE bytes、patch 数、每帧清洗/落图/React commit 耗时。
2. 使用 `累计 SSE bytes / 最终规范 JSON bytes` 衡量放大率。
3. 有证据后再引入稳定节点 ID 的增量 patch、分支批量提交及合并调度；不要先无依据重写整个渲染层。

## 8. 评测、观测与质量闭环

### Q13. 当前评测高分不能代表用户拿到高质量最终图【P2 / 复现】

**本次结果**：新构建的 core/ai 上，93 条离线样本全部通过，各意图维度 100%。这验证的是规则路由和样本预期一致，不是主模型、真实搜索、图片匹配和最终导出正确。

还存在更具体的验收漏洞：

- [Live parser](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/evals/ai-intent/run.mjs#L221)收集 intent/map/search，但没有要求 `done`，也没有把 SSE `error` 作为这轮失败。
- 本次构造“正确 intent_spec + error、无 map”的流，得到 **intentPassed=true、mapScore=null、judgeResult=null**。
- [聚合](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/evals/ai-intent/run.mjs#L400)以 intentScore 作为主要结果；[strict](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/evals/ai-intent/run.mjs#L458)只检查 archetype/structure/tier 的 90% 阈值，没有把生成失败、缺图、mapScore 或 Judge 低分变成同等阻断项。
- `multi_turn_edit` Live 请求没有携带真实导图上下文；也没有继续走完澄清/大纲确认后的生成闭环，见[请求构造](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/evals/ai-intent/run.mjs#L205)。
- [线上指标](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/metrics.ts#L94)已有意图、层级、grounding、时长和字节，但未看到质量约束通过率、证据支持率、图片加载成功率、自动配图被删除率、最终画布首图耗时等结果级指标。

**建议**

- 分成路由回归、供应商契约、搜索质量、图片相关性、完整生成、导出保真六类门禁。
- Live 必须区分 expected clarification 与 expected final map；需要地图却没地图即失败。
- 硬约束、终态、证据真实性、导出缺失不可被平均分冲淡。
- 真实质量评估用盲测人工标注集与固定证据快照，Judge 只是辅助；不同模型/策略比较应共用任务、来源与版本。
- 遥测只记录允许的枚举、计数、时间和匿名聚合，不上传用户原文/图片内容。

## 9. 优先实施路线与验收标准

以下保留原始基线的建议，执行前以开头的主分支复核为准；不要重复实施已经合入的修复。

### 第一批：修复“错误地宣称成功”

1. **Q01**：模型终态协议、严格最终 JSON/Schema、partial 状态。
2. **Q02/Q07**：硬约束门禁、主干预算、截断通知；质量报告落入用户可见结果。
3. **Q03/Q04**：统一引用/图片证据池，禁止模型自述自动升级为验证事实。
4. **Q05**：删除强制配图兜底；合法空匹配保持为空。
5. **Q06**：PNG 外链图处理与保真报告一致；对无法嵌入明确告知。

这些工作无需先引入新的大型 RAG 平台或改写核心渲染引擎。

### 第二批：让搜索和长资料更可靠

- Q08：原文覆盖率、按章节分块事实提取、缺失提示。
- Q09/Q10：搜索策略统一、查询拆分与角度覆盖、证据 freshness/适用范围、逐事实绑定。
- Q14：按操作动态加载任务字段和证据，而非固定发送压缩后的同一份上下文。

### 第三批：基于观测优化耗时与交互

- Q11/Q12：拆分阶段时间、外链资源预算、文本与图片独立完成、patch 字节放大率。
- Q13：升级 Live gate 和质量事件，再做 A/B；先确认用户真正慢在哪里。
- 浏览器补测：30/120/1,000 节点，含长备注/多图/混合布局，桌面与中端移动设备分别采样。

### 建议的最小验收矩阵

| 维度 | 验收目标 |
| --- | --- |
| 失败识别 | 失败/截断供应商响应被错误记为 completed：0 |
| 硬约束 | 已明确接受的分支数、必含/排除要求全部满足，或明确标记未完成；不能静默成功 |
| 文档完整性 | 无未披露的节点/字段裁剪；所有主干保留 |
| 引用 | 被标为 verified 的 URL/ID 100% 可追溯；直接引文能定位到保存的原文 |
| 图片证据 | 模型文本中的陌生 URL 自动晋升 verified：0 |
| 图片匹配 | 明显无关负例不得自动挂载；合法空匹配不得兜底覆盖 |
| 导出 | 外链失败不再“丢图但声明完整”；对实际产物执行图片数/像素或资源内容断言 |
| Live 评测 | 需要成图的任务遇到 error、缺 done、缺 map 均失败；mapScore 和硬约束进入 gate |
| 性能 | 分别建立 submit→首个可用图、文本完成、图片完成、交互延迟的 p50/p95；本次数据不足以设可信线上阈值 |
| 用户效果 | 记录重生成/修正、配图删除、人工保留比例；不能用请求成功率替代结果满意度 |

## 10. 本次验证记录与可复现输入

### 10.1 已执行

| 验证 | 结果 | 能证明什么 |
| --- | --- | --- |
| 现有 AI/搜索/来源/生命周期定向 Vitest：7 文件 | 112/112 通过 | 已覆盖协议与规则行为仍成立 |
| 临时审计特征测试 | 13/13 通过 | 13 个现存边界行为确实可重现；不是“13 个缺陷已修好” |
| 合并运行上述 8 文件 | 125/125 通过 | 审计探针没有破坏现有用例 |
| core、ai 当前源码构建 | 均通过 | 离线评测未使用未经刷新的旧 dist |
| 评测框架 node:test | 10/10 通过 | 数据集、评分器和运行器现有规则成立 |
| `ai-dist` 严格离线评测 | 93/93，通过率 100% | 确定性意图分类，不是真实生成准确率 |
| 合成失败流调用 Live scorer | 错误仍得到 intentPassed=true | 验证 Q13 的失败漏判 |
| 无界面编辑器基准 | 3 次全部通过 | 第 7.1 节的本地阶段计时 |

定向 AI 测试有一条既有警告：`Recursive reference detected ... Defaulting to any`。本次没有将它当成测试失败，也不据此单独推断线上问题。

没有运行全量 lint、全量 typecheck、web build、完整 E2E 或真实供应商评测；本次交付是分析文档，不是对整个仓库所有质量门槛的通过声明。临时审计测试在完成验证后删除，未留下产品代码或临时测试改动。

### 10.2 重跑已有验证

在仓库根目录，使用已安装的依赖：

```powershell
pnpm exec vitest run packages\ai\test\intent-and-quality.test.ts packages\ai\test\ai.test.ts apps\web\test\ai-intent-router.test.ts apps\web\test\ai-search.test.ts apps\web\test\ai-required-search.test.ts apps\web\test\ai-lifecycle.test.ts packages\editor\test\ai-chat-sources.test.ts
pnpm --filter @loomind/core --filter @loomind/ai build
node --test evals\ai-intent\eval.test.mjs
node evals\ai-intent\run.mjs --adapter=ai-dist --strict --format=json
pnpm benchmark:editor
```

### 10.3 13 个临时探针的输入/输出契约

这些是为了确认当前行为而写的特征测试；未来修复时应将期望反转，纳入对应现有测试文件。

| 编号 | 入口与最小输入 | 当前观察结果 |
| --- | --- | --- |
| R01 | `evaluateAndRepairGeneratedMap`：允许首页，引用同源未检索子路径 | 引用保留，strippedCitationCount=0 |
| R02 | 同入口：allowedSourceIds 包含 src-1，但 quote 是任意文本 | 引用保留 |
| R03 | 根 Strategy + Vision/Audience/Positioning/Channels/Culture/Partners/Roadmap 七个空叶 | score=100、passed=true、depth=1、concreteNodeRatio=0 |
| R04 | constraints.targetBranchCount=6，实际 Cost/Speed/Risk 三分支 | score=90、passed=true，missing 含 branches=6 |
| R05 | `sanitizeAiMindmapPartial`：1 + 12 + 12×12 节点 | 157→120 节点，12→10 主分支，无 truncated 字段 |
| R06 | `extractSourcePassages`：60 段，各为编号 + `"Unique contractual detail. "` 重复 20 次 | 60→24 段，33,238→13,247 字符 |
| R07 | `parseGrokMediaSearchResponse`：completed 空工具 + output_text 中 JSON 图片列表 | 文本声明的陌生图片进入 images |
| R08 | `matchImagesToMapNodesHeuristically`：Database transactions 对 Cat portrait | 猫图分配到根节点 |
| R09 | `classifySearchSource`：显式指定 personal.example.net | 返回 official |
| R10 | `runProOpenAiStream`：只返回中心主题，要求 6 分支、Rollback、任务 | quality.passed=false，但发出 done |
| R11 | 同入口：未闭合树 JSON delta + response.failed | 未报错，发出 done |
| R12 | 同入口、intent=chat、无搜索结果：setProvenance 含陌生 URL | 原样发出 commands |
| R13 | 外链 AI attachment + PNG 同配置 SVG 序列化 + fidelity report | 中间产物无图片 URL，报告仍 full；普通 SVG 保留远程 href |

其中 R11 可用以下供应商 SSE 夹具复现。将测试中的 `fetch` 替换为返回这段流的 Response，Content-Type 为 `text/event-stream`，调用[runProOpenAiStream](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/apps/web/worker/ai-providers.ts#L1481)：

```text
event: response.output_text.delta
data: {"type":"response.output_text.delta","delta":"{\"root\":{\"title\":\"Partial map\",\"children\":[{\"title\":\"Only first branch\"}"}

event: response.failed
data: {"type":"response.failed","response":{"status":"failed","error":{"code":"server_error"}}}

```

R07 的最小搜索结果对象如下；无需真实网络：

```json
{
  "status": "completed",
  "output": [
    {"type": "web_search_call", "status": "completed", "action": {"type": "search", "sources": []}},
    {"type": "message", "content": [
      {"type": "output_text", "text": "{\"images\":[{\"image_url\":\"https://images.example.com/not-in-tool-results.jpg\",\"title\":\"Unverified picture\"}]}"}
    ]}
  ]
}
```

额外的 Live 评测探针选取数据集 `exec-zh-01`，返回符合样本预期的 `intent_spec`，紧接 `error`，无 `done`、无 `map_patch`；调用[runLiveSample](https://github.com/Xiejiayun/loomind/blob/a1442f7fe867146eb0de5572958d4c24573ed6a9/evals/ai-intent/run.mjs#L184)并注入本地 fetch stub，得到：

```json
{
  "fixture": "exec-zh-01",
  "observedServerError": true,
  "intentPassed": true,
  "mapScore": null,
  "judgeResult": null
}
```

## 11. 原始基线的最终判断

Loomind 已具备较完整的 AI 创作与编辑能力，当前最明显的提升空间在于**交付契约**：

> 先保证“不完整不会说完成、无证据不会说已验证、无关图片不会硬配、导出缺失不会说完整”，再追求更多节点、更深搜索和更多模型协作。

优先完成第一批修复，并用真实且可复现的任务/证据快照建立质量基线，比在没有结果门禁的情况下继续增加模型能力，更能稳定提升用户感知。
