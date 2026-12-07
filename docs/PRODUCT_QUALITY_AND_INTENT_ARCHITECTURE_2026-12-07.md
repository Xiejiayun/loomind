# Loomind 产品品质全景审计与高精度建图意图识别架构方案

- **日期**：2026-12-07
- **代码基线**：`main @ 8b2def3`（已同步核对 PR `#196`–`#200` 最新状态；早期分析基线为 `66047ea`，本报告已将 PR `#200` 新近修复项单独标注，避免重复施工）
- **审查范围**：`@loomind/core`（数据模型、布局引擎、命令/CRDT、编解码）、`@loomind/ai`（SSE 协议、流式 Patcher、提案层、MCP）、`@loomind/editor`（React 混合画布、AI 对话、Spatial Diff、EvidenceDrawer、工具栏与移动端）、`apps/web`（首页创作流、Worker AI 代理、持久化与可观测性）
- **文档目的**：作为后续产品品质打磨与「用户建图意图精准识别 → 最优方案生成」专项优化的统一参考规格与实施路线图。

---

## 一、执行摘要（Executive Summary）

Loomind 的工程底座已相当扎实：具备自研 60fps 混合画布与 RBush 视口裁剪、9 种布局插件与分支混排、Loro CRDT 实时同步、Spatial Diff 空间提案、EvidenceDrawer 溯源抽屉、导演版 Pitch 2.0、文稿编译器、导出保真契约报告，以及 PR `#200` 刚落地的 D1 `content_blobs` 压缩外置、`trigram` External Content FTS5、D1 Read Replication 会话、Cron GC 和公开分享安全加固。

然而，从**最终用户的产品品质感知**与**「一句话/一段资料 → 精准识别意图 → 输出最准确导图方案」**这一核心价值命题来看，当前产品仍存在巨大的跃升空间，甚至有若干直接导致建图翻车的 P0 硬伤：

1. **入口意图误判硬伤**：首页创作框把任何包含换行 `\n` 的多段自然语言/会议纪要/PRD 强制判定为“静态大纲”，直接跳过 AI 机械平铺成畸形树，且无切换回 AI 提炼的入口。
2. **Tavily 联网检索前置强耦合**：几乎所有 `generate_map` 和 `chat` 都同步阻塞先搜 Tavily（超时 12s、全局共享 1,000 次/月硬上限）；无 Key、超时或满额即直接 503/报错中止生成，个人规划、笔记提炼与头脑风暴既白等数秒，又常被搜到的泛百科网页污染意图。
3. **意图理解层缺位 + 表达通道被 Schema 腰斩**：`generate_map` 只有一段 7 行通用 System Prompt，没有意图分类与框架匹配；6 个节点快捷动作甚至没有专属 Prompt 规则；`AiMindmapStreamSchema` 缺失 `matrix`/`indented`、`note`/`callout`/`provenance`/`summaries`/`boundaries`/`relationships`，`markers` 为死字段；`sourcePassages` 前后端断链，导致 `EvidenceDrawer` 处于休眠态。
4. **编辑器交互工艺（Craft）与核心表达天花板**：流式生成时画布不自动居中（分支出屏）；AI 失败清空输入且无重试；历史 AI 消息撤销按钮调用全局 `undo()` 会误撤最新编辑；流式生成依靠 600ms 启发式窗口无法保证严格单步 Undo；全仓散落 13 处原生 `window.confirm`/`window.prompt`；节点备注图标点不动、缺节点悬浮快捷条、Spatial Diff 默认关闭且固定坐标碰撞、14 套内置模板被前端雪藏；`matrix` 布局硬编码仅 2 列、`treeTable` 缺列头与结构化属性、`task` 仅二态、文档级缺意图持久化字段。
5. **零 AI 意图评测（Eval）与零意图级线上遥测**：所有 AI 测试仅覆盖协议、分帧、超时退款与 Mock 回放；`metrics.ts` 仅记录延迟与字节数（且遗漏多条新 API 路由），无法量化“生成准不准、撤销率多少、布局选错率多少”。

> **与 PR `#200`（`8b2def3`）状态对齐**：以下此前存在的后端/D1 问题**已于 `#200` 修复，无需重复立项**：
> - `content_blobs` RowID 压缩存证（消除 `WITHOUT ROWID` 大字段溢出页放大）及可选 R2/KV 卸载；
> - External Content `trigram` FTS5 重建（解决 CJK 子串搜索与保存时全库删除扫描）；
> - `public_pinned_revision` 在 20 版淘汰中受保护且不再降级泄露最新草稿；
> - `public-links.ts` 升级为 `PBKDF2-SHA256` + 常量时间比较；
> - `agent-api.ts` 补齐 20 版裁剪、`pruneBlocks`、`replaceCheckpoint` 及 `account_entitlements.mcp_enabled` 校验；
> - `ai.ts` 接入 `account_entitlements.ai_daily_limit`；`workspace-templates.ts` 补齐软删校验与知识索引同步；`workspaces.ts`、`collab.ts`、`sharing.ts:238` 补齐软删过滤；新增 `idempotency_keys` 与 Cron 维护任务。
>
> 仍残余的小范围收口项（如 `sharing.ts:202,253,255,303` 撤销/移人时的 `deleted_at IS NULL`、`metrics.ts` 路由白名单遗漏、`loro-adapter.ts:881` 默认枚举拼写、`opml` 保真文案偏差）均已精准归类至下文 P0 清单。

---

## 二、产品现状全景审计（代码级证据）

### 2.1 AI 建图与意图链路审计（`packages/ai` + `apps/web/worker`）

#### 现状端到端数据流
1. **首页路由与误判**（`apps/web/src/WorkspaceApp.tsx:765-805`、`apps/web/src/outline.ts:31-65`）：只要输入包含 `\n` 且 `parseOutline()` 解析出 `children.length > 0`（对无 `#`/列表符的普通多行段落，直接把第 1 行当 root、后续行全当一级子节点），提交按钮静默变为「从大纲创建」，完全跳过 AI。
2. **编辑器内建图触发**（`packages/editor/src/chrome/AiChatPanel.tsx:185-195, 241-308`）：仅靠 `isGenerationSeed`（单节点且标题未改）把首轮输入自动路由为 `intent = "generate_map"`；进入画布后直接自动盲跑（`380-392` 行），无意图确认或骨架预览。已有内容后全部自由输入默认走 `intent = "chat"`，节点菜单提供 7 个 `NodeAiActionKind`（`expand | tasks | summarize | cluster | elaborateNote | restyle | critique`，`packages/ai/src/actions.ts:46-53`）。
3. **客户端上下文打包与限制**（`packages/ai/src/protocol.ts:318-329, 348-462`）：`MAX_PROMPT_CHARS = 2_000`、`MAX_CONTEXT_CHARS = 16_000`、`MAX_NODES = 120`、`MAX_DEPTH = 6`、`MAX_CHILDREN_PER_NODE = 12`、`history` 最多 6 轮（每轮截断 400 字）、`sourcePassages` 最多 24 段。`serializeAiContext()` 会剥离 `doc.assets`，且**不包含** `summaries`、`boundaries`、`relationships`、`callout`、`href`、`equation`、`markers`、`floatingTopics`。
4. **Worker 限流、强耦合联网与模型组装**（`apps/web/worker/ai.ts`、`ai-search.ts`、`ai-providers.ts`）：
   - `ai.ts:120-131`：`buildConfigStatus()` 强制要求同时配置 `TAVILY_API_KEY` 与 `DB`，缺一则标记不可用并返回 503；请求体硬上限 `64 KiB`（16 行），`prompt` 上限 `2_000` 字（165 行）。
   - `ai-search.ts:8-9, 279-294, 593-641`：除少数无文字图内动作（`restyle | cluster | summarize`）及固定正则纯样式切换外，所有请求均同步阻塞执行 1–2 次 Tavily 搜索（超时 12s，全局 `search:tavily` 桶月限 1,000 次）；超时/错误/满额均直接 `throw` 阻断生成，无降级回退。
   - `ai-providers.ts:73-165, 455-498`：默认模型 `PRO_LLM_MODEL = "gpt-6.2-sol"`，支持 `/responses` 与 `/chat/completions` 回退（`temperature: 0.4`），但**均未传递 Strict JSON Schema / `response_format` 约束**。
   - `ai-providers.ts:88-133`：`generate_map` 共用单一 7 行通用 System Prompt；其余动作除 `chat` 与 `critique` 有 3–4 行补充外，**`expand / tasks / summarize / cluster / elaborateNote / restyle` 无任何专属 Prompt 规范**。
   - `ai-providers.ts:333-358`：每 60ms/80ms 通过 `parsePartialJsonLoose()` 全量重扫累计文本并重新序列化整棵树发送 `map_patch`（$O(N^2)$ 字节放大，上限 16 MiB）；客户端 `verify` 步骤（`packages/ai/src/actions.ts:838-853`）仅做节点数量统计，无任何语义/结构/约束质检。

#### 6 大 AI 意图与准确度根因缺口
| 缺口编号 | 问题定位 | 关键源码位置 | 对用户结果的直接伤害 |
|---|---|---|---|
| **AI-1** | **零意图理解层**（One-Size-Fits-All Prompt） | `worker/ai-providers.ts:88-133`、`packages/ai/src/protocol.ts:21-30` | 把决策对比、排期 WBS、故障复盘、读书笔记、会议纪要全部按同一套泛化指令生成，缺少专业思维框架，6 个节点快捷操作输出稳定性差 |
| **AI-2** | **无自适应澄清与显式假设透明化** | `packages/ai/src/protocol.ts:295-312`、`AiChatPanel.tsx:249,302` | 短模糊词（如“增长”“出海”“性能优化”）直接盲猜画满整图，猜偏后用户只能推倒重画 |
| **AI-3** | **表达契约大幅窄于 Core 能力** | `packages/ai/src/schema.ts:3-50`、`stream-patcher.ts:119-148` | 结构缺 `matrix`/`indented`、配色仅 5/11 套；节点不支持 `note`/`callout`/`citations`/`href`；`markers` 定义了却未应用（死字段）；整图无法生成 `summaries`/`boundaries`/`relationships` |
| **AI-4** | **长材料断链与多行误判** | `WorkspaceApp.tsx:765-774`、`outline.ts:31-65`、`protocol.ts:150-167` | 粘贴多段需求/会议纪要直接变机械平铺树；`2,000` 字上限阻断长文；前端 0 处传入 `sourcePassages`，`EvidenceDrawer` 沉睡 |
| **AI-5** | **Tavily 前置强耦合** | `worker/ai.ts:120-131`、`worker/ai-search.ts:279-294,593-641` | 个人规划/私有材料被无关网页污染；无谓增加 1–12s 首字延迟；全局 1,000 次/月硬顶易打穿；搜失败即 503 拒服 |
| **AI-6** | **无生成后质检、无结构化约束、零 Eval** | `worker/ai-providers.ts:455-482`、`actions.ts:838-853`、`worker/metrics.ts` | 无 Strict JSON Schema、无空话/超长标题/硬约束核验、无生成后 1-Click 转向、无离线评测集与线上意图质量指标 |

---

### 2.2 产品 UX 与编辑器工艺审计（`packages/editor` + `apps/web/src`）

#### 端到端 7 条创建/进入路径的核心断点
1. **Landing → 强制登录拦截**（`apps/web/src/App.tsx:77-96`、`LoginForm.tsx:85-186`）：旧 `/try` 已重定向至 `/app`，未登录需跨过“点击按钮 → Turnstile 验证 → 再点 Google OAuth”三步串行门禁，无法先试一句 prompt 或感受画布。
2. **Home 创作框单行盲跑 + 多行误判**（`WorkspaceApp.tsx:741-941`）：硬编码 `DEFAULT_TEMPLATE_ID = "blank-organic"`；无目标/结构/深度芯片；4 个硬编码 `sparks` 不带结构语义；进入画布即盲跑覆盖。
3. **`⌘K` 跨图知识命中无法键盘导航**（`apps/web/src/WorkspaceCommandK.tsx:194, 231-252`）：`stepCommandIndex` 只遍历 `items`，下方 `knowledgeHits` 只能鼠标点。
4. **14 套内置模板被前端雪藏，且文档漂移**（`packages/core/src/theme/templates.ts:22-542`、`README.md:34-36`）：`/app/create` 已重定向回 `/app`，前端已无内置模板选择器（仅工作区有需手工创建的团队模板），而 `README.md` 仍宣传 14 模板 Create 页。
5. **导入入口过深**（`TopToolbar.tsx:197-208`、`ImportModal.tsx:60,105`）：首页和列表页无法直接导入 `.xmind`/`.md`/`.opml`/`.json`，必须先建空白图再导入并触发原生 `window.confirm` 警告覆盖。
6. **AI 追问与 Spatial Diff 隐藏太深**（`AiChatPanel.tsx:122-128, 306`、`SpatialDiffLayer.tsx:48-55, 177-180`）：`reviewMode` 默认 `false` 且排除 `generate_map`；幽灵预览卡用固定世界坐标偏移（`offsetX = 54`、`top = box.y - 88 - idx * 12`），未参与布局防撞，易遮挡真实节点且在 `org`/`timeline`/`matrix` 下错位。
7. **流式生成不自动居中**（`HybridCanvas.tsx:239-259`）：`useLayoutEffect` 仅监听 `layoutKey = ${sheet.id}:${sheet.structure}:${sheet.spacing}:${drillRootId}`，默认 `mindmap` 下长出几十个节点时视角不动，分支直接溢出屏幕。

#### 高频编辑器工艺（Craft）与移动端短板
- **13 处原生浏览器弹窗**（实码全仓核验：11 `confirm` + 2 `prompt`，破坏暗色主题与“安静软件”体验）：
  - `packages/editor`：`AiChatPanel.tsx:1037`、`CanvasDock.tsx:261`、`ImportModal.tsx:60,105`；
  - `apps/web/src`：`AccountControl.tsx:87,91`、`ShareDialog.tsx:53,142,168,193`、`TeamTemplates.tsx:24`、`VersionHistoryDialog.tsx:112,121`。
- **画布高频交互摩擦**：
  - 节点备注图标是不可点击的静态 `<span>`（`TopicCard.tsx:586-590`），查看/编辑长备注必须切到右侧 FormatPanel 最底部；
  - 缺少选中节点的悬浮微型工具条（`+ 子主题 / ✨ AI 魔棒 / ☑ 任务 / 📝 备注 / ⋯ 菜单`）；
  - 插入节点联系（`CanvasDock.tsx:113-127`）硬连第一个兄弟节点，不能点选目标节点；超链接弹窗不支持创建底层已实现的 `mapTopic` 跨图双链与 `topic` 内链；
  - 内联富文本编辑浮条硬编码亮色（`TopicEditor.tsx:111`：`bg-white border-slate-200 text-slate-700`），暗色模式下极其突兀；
  - 删除节点后焦点强跳回 `rootTopic.id`（`HybridCanvas.tsx:1004`、`ContextMenu.tsx:343`），打断连续键盘修剪节奏；
  - 插入公式写入硬编码 `E = mc^2`、插入备注写入占位字符串，均不自动聚焦编辑器（`CanvasDock.tsx:248-254`）；
  - AI 报错后清空原输入框且无「重试 / 编辑重发 / 降级继续」，停止生成无「接着补全 / 一键清空回退」；每条历史 AI 消息均挂全局 `undo()` 按钮（`AiChatPanel.tsx:856-864`），点旧消息会误撤最新手动编辑。
- **顶部 Chrome 拥挤与样式/i18n 漂移**：`EditorWorkspace.tsx:326-405` + `TopToolbar.tsx:86-301` 单行塞入 15+ 控件（且将危险的“删除导图”常驻平级摆放）；多处弹窗与按钮（如 Backlinks、PlanUsage、McpConnect）硬编码英文或内联样式。
- **移动端短板**：`ContextMenu` 仅绑 `onContextMenu`（`TopicCard.tsx:309`），iOS Safari 长按打不开菜单；移动端 AI 与格式面板全屏覆盖（`MindmapEditor.tsx:476`），看不见画布实时生长；小屏顶栏两行 + 底部双栏挤压画布可视高度不足 65%；`SpatialDiffBar` 窄屏易溢出。

---

### 2.3 核心引擎表达力与平台边界审计（`packages/core` + 残余平台项）

#### 核心数据模型与 9 种布局的真实表达天花板
即便 AI 100% 理解了用户意图，当前 Core 模型与布局仍有以下结构瓶颈：

| 典型用户意图 | 当前 Core 能力 | 结构性天花板（源码证据） |
|---|---|---|
| **方案对比 / 决策评估** | `matrix`、`treeTable`、`labels`(≤6) | `matrix.ts:15` 硬编码**最多 2 列**卡片网格，无法做 N 方案 × M 维度交叉矩阵；`treeTable.ts:9-220` 无列标题行与固定属性列；节点无结构化 `properties`（成本/收益/评分/风险），只能硬塞字符串进标题 |
| **项目路线图 / 执行计划** | `timeline`、`task`、`relationship` | `task` 仅支持 `todo \| done`（`document.ts:132`），缺 `in_progress`/`blocked`、优先级、负责人、起止日期、进度；`timeline.ts:34` 强制水平奇偶交替上下排，无垂直模式或阶段跨度条；`relationship` 无语义类型（`depends`/`blocks`）与单双向箭头枚举 |
| **SOP / 排障决策树** | `logic`、`fishbone`、`relationship` | `LayoutEdge`（`layout/types.ts:73-85`）不支持父子条件边标签（如“是/否”“超时 >5s”）；`routing.ts:7-36, 56-83` 关系线锚定在**节点中心**而非边缘端口，多连线易穿卡遮挡 |
| **组织架构 / 职责分工** | `org` | `org.ts:20-35` 仅支持单一严格树，无助理/虚线汇报（dotted-line）或结构化角色/人数属性 |
| **持续共创 / 跨模式编译** | `MindmapDocument`、`brief-compiler.ts` | 文档/Sheet 无持久化意图字段（`document.ts:197-231`），后续追问、扩写、Red Team 或编译 PRD 时彻底遗忘初始意图与约束；`brief-compiler.ts` 忽略 `summaries`/`boundaries`/`relationships` 且截断 `note` 至首行 |
| **细节渲染与编解码保真** | `engine.ts`、`xmind.ts`、`svg-serializer.ts`、`opml.ts`、`diff.ts` | `engine.ts:675-681` 硬编码 `summary.brace` 只绘花括号（忽略 `bracket`/`angled`/`round`）；`xmind.ts` 导出丢弃 `href`/`provenance`/子分支 `topic.structure`/样式；`svg-serializer.ts` 不画 `markers`/`note`/`href`/`provenance` 图标；`fidelity.ts:120-124` 宣称 OPML 保留 tasks 但 `opml.ts:55-63` 未读写；`diff.ts` 不检测节点移动与关系/外框变更 |
| **事务原子性与 CRDT 边界** | `commands.ts`、`sync-adapter.ts`、`loro-adapter.ts` | 无 `batch`/`transaction` 命令原语，AI 流式生成仅靠 600ms `coalesceKey` 合并（`loro-adapter.ts:20, 219-223`），超时会拆碎 Undo；`loro-adapter.ts:881-882` V2 反序列化默认枚举拼错（`"both"/"normal"` 非合法 `"bilateral"/"balanced"`）；`floatingTopics`/`summaries`/`boundaries`/`relationships` 在 Loro 中整对象 JSON 存 LWW |

#### PR `#200` 之后仍需收口的平台/客户端可靠性项
- **残余 4 处软删过滤**：`apps/web/worker/sharing.ts:202, 253, 255, 303`（撤销直接/链接邀请及移除导图成员的子查询仍缺 `deleted_at IS NULL`）。
- **观测路由白名单遗漏**：`apps/web/worker/metrics.ts:4-29` 漏掉了 `/api/tokens`、`/api/account/entitlements`、`/api/knowledge/search`、`/api/v1/*`、`/api/mindmaps/:id/backlinks`、`/api/mindmaps/:id/revisions/:rev/milestone`（全部落入 `"unmatched"`）。
- **客户端存储与实时协作长远天花板**：
  - `apps/web/src/persistence.ts:808-902` 工作区加载 `listLocalMaps` 需反序列化所有整图 JSON/Loro 快照仅为了取列表摘要；
  - `apps/web/src/drafts/ai-chat.ts:39, 102` 把最多 100 条 AI 历史存入同步阻塞且限额 5 MiB 的 `localStorage`（超限静默丢失），应迁入 IndexedDB；
  - 实时协作仍基于 2s HTTP 轮询 D1（`apps/web/src/drafts/collab.ts:412`），且所有图片仍 Base64 内联在 4 MiB 文档内（`DRAFT_LIMIT`），未来高并发与多图场景需分阶段演进至 Durable Objects（WebSocket）与独立媒体对象外置；
  - 离线超 200 帧后冲突降级为整图二选一 409，缺少基于 `diff.ts` 的分支级三方合并；
  - SDK 侧：`@loomind/editor/styles.css` 当前带全局 Tailwind Preflight 重置可能污染宿主应用样式（`docs/PACKAGES.md:76`）。

---

## 三、核心架构设计：高精度建图意图识别与最优方案生成闭环

要让「用户建一张导图」从“单次盲猜画一棵泛化标题树”跃升为“**精准识别意图、结构对型、内容扎实、一键可调焦**”，必须让 **UX 入口 × AI 意图流水线 × Core 表达模型** 三层严格协同，且遵循**不破坏 `@loomind/ai` / `@loomind/editor` 外部 SDK 向后兼容性**的工程红线。

### 3.1 总体三层协同架构

```text
[1. 入口分流与低阻力意图锚定 — UX 层 (apps/web + packages/editor)]
  • 升级输入分类器（Input Intent Detector）：
      A. 一句话/主题想法  → AI 织图
      B. 严格缩进/MD大纲 → 默认直接转导图 + 并排提供「保留原结构 | 让 AI 提炼重组」一键切换
      C. 长文本/纪要/PRD  → 不再误判为大纲！放宽输入长度，客户端按段切分为带行号 locator 的 sourcePassages
      D. URL/参考链接     → 标记为参考上下文而非字面标题
  • 单行可选「零阻力意图芯片」（全部默认自动，绝不阻断回车直出）：
      [目标场景 ▾] · [结构形态 ▾（9结构 + 14模板起点）] · [颗粒度 ▾（速览/标准/深度执行）]
  • 输入 >8 字时在芯片上静默亮起预判标签（如「猜测：决策对比 · 树表」），一键改选即消灭 80% 偏差

        │ 携带 { prompt, sourcePassages?, userIntentHints? }
        ▼
[2. 自适应意图路由与 4 阶段生成流水线 — AI Worker 层 (apps/web/worker + packages/ai)]
  • Stage 0 (0ms 确定性预处理)：校验与切段、检测用户显式硬约束（语言/分支数/必含词）
  • Stage 1 (Intent Router，支持可选快模型 PRO_ROUTER_MODEL，未配则复用 PRO_LLM_MODEL)：
      输出结构化 MindmapIntentSpec（7 大核心槽位 + ambiguity 评分 + 搜索重写 Query）
  • 条件化 Tavily 检索：
      仅 groundingPolicy === "web_verify" 时触发精准重写 Query 搜索；
      无 Key / 超时 / 月满额时自动降级继续生成并标注“仅基于模型与输入”，彻底消除 503 阻断
  • 三档自适应路由（按 不确定性 × 返工代价）：
      - Tier A（明确，~70%）：先推可选 SSE `intent_spec`（展示可点选假设胶囊），立即按场景框架流式出图
      - Tier B（极短高歧义，~20%）：发 `clarify`（≤2 题单选 + 一键“按默认直接生成”，不扣每日 Pro 配额）
      - Tier C（长文 >1500 字 / 深度复杂方案，~10%）：把只读 ExecutionPlan 升级为可编辑 `outline_draft` 骨架确认卡
  • Stage 2 (Schema-Constrained Streaming Generation)：
      按 goalArchetype 注入模块化框架 Prompt；优先启用 Strict JSON Schema（旧网关自动回退）；
      放宽 map_patch 节流至 150–250ms 且仅在节点增量变化时推送（零破坏性削减 70%+ SSE 流量）
  • Stage 3 (生成后质检与修复护栏)：
      规则校验（根标题防照抄问句、超长标题自动拆至 subtitle/note、空话黑名单、硬约束覆盖、URL 防伪造）；
      硬缺陷（<8% 请求）触发一次短上下文增量 ops 修补，并在 verify 步骤如实报告

        │ 富语义输出 + 事务级单步 Undo
        ▼
[3. 富语义落盘、可视化编排与共创转向 — Core + Editor 协同层]
  • Core 持久化文档级真相：MindmapSheet.intent?: SheetIntentProfile（v1 可选字段，随 JSON 与 Loro 同步）
  • 打通全表达通道：note / callout / markers / provenance(citations) / indented / matrix，及流尾批量落盘 summaries / boundaries / relationships
  • 确定性单步 Undo：为单次 AI 生成提供事务边界（不再被 600ms 窗口打碎）
  • Editor 体验闭环：流式平滑 Auto-Fit 视角跟踪 + 新节点微光高亮 + 底部一次性「意图调焦 Pivot Chips」
    （换视角 / 换结构并重塑内容 / 补任务与备注 / Red Team 质检）；二次修改默认启用防碰撞 Spatial Diff

        │ 零 PII 遥测 + 离线 Eval
        ▼
[4. 持续可度量闭环]
  • 线上零 PII 指标（metrics.ts v2）：intent_archetype、clarify 触发/跳过率、30s 内撤销率、手动换布局率、Spatial Diff 采纳率
  • 离线黄金 Eval 集（80–100 题双语）：确定性约束检查 + LLM-as-a-Judge 5 维 Rubric，每次调整 Prompt/路由必跑回归
```

### 3.2 结构化意图槽位定义（`MindmapIntentSpec`）

在 `packages/ai/src/intent.ts` 新增 Zod Schema，将任意建图输入解析为 7 个一等槽位：

| 槽位 | 类型 / 枚举 | 核心职责 |
|---|---|---|
| `inputKind` | `topic_seed \| question \| raw_notes \| structured_outline \| source_doc \| url_reference \| map_edit` | 决定走「原创方案生成」「忠实提炼/重组」还是「局部增量编辑」 |
| `goalArchetype` | `decision_compare`（选型对比）\| `execution_plan`（排期/WBS）\| `root_cause`（故障/因果复盘）\| `system_breakdown`（架构/系统拆解）\| `knowledge_study`（学习/读书）\| `brainstorm_strategy`（策略发散）\| `meeting_sop`（纪要/SOP）\| `org_hierarchy`（组织权责）\| `source_synthesis`（长文忠实萃取） | 选择专属领域思维框架 Prompt 模块，彻底告别“泛化科普风” |
| `recommendedStructure` | 全量 9 结构 + `direction`（严格对齐 Core 能力） | **阶段对齐规则**：P0 阶段 2×2 对比（SWOT/四象限/两方案）映射 `matrix`，N×M 多方案多维度对比先映射 `treeTable`；P1 升级 `matrix` 真二维多列后再全面映射 |
| `granularity` | `executive`（2–3层，15–25节点）\| `standard`（3–4层，30–55节点）\| `deep_actionable`（4–5层，60–100节点含 task/note/metrics） | 控制信息密度，避免“太空泛”或“太杂看不清” |
| `audienceAndTone` | `{ role?: string; domain?: string; tone: "analytical" \| "actionable" \| "pedagogical" \| "creative" }` | 决定术语深度与行动导向（如面向高管汇报 vs 面向研发落地） |
| `groundingPolicy` | `none`（纯思维/个人规划/私有材料）\| `user_sources_only`（严格忠实粘贴原文）\| `web_verify`（需时效/官方文档/产品参数） | **精准解耦 Tavily**，预计减少 50–70% 无效搜索调用与 1–5s TTFT |
| `constraints` | `{ language?: string; mustInclude?: string[]; exclude?: string[]; targetBranchCount?: number; timeHorizon?: string; includeTasks?: boolean; includeMetrics?: boolean; includeRisks?: boolean }` | 供 Stage 3 校验器逐条做确定性核验 |
| `ambiguity` | `{ score: 0..1; assumptions: Array<{ key, value, alternatives }>; clarifyingQuestions?: Array<{ id, question, options, allowCustom? }> }` | 驱动 Tier A 假设胶囊 / Tier B 极速澄清 / Tier C 骨架确认 |

### 3.3 跨层架构关键对齐约束（防冲突、防过度设计）

经交叉核验，在落地时必须严守以下 **6 条工程约束**：

1. **文档级意图单一真相**：`MindmapSheet.intent?: SheetIntentProfile` 存入文档模型本身（v1 向后兼容、跨端与 Loro 自动同步）；`apps/web/worker/ai-chat.ts:20-100` 白名单仅额外放行轻量的交互态字段（`clarification` / `pivotSuggestions`），避免关掉对话或导出编译时意图丢失。
2. **保护 `@loomind/ai` 与 `@loomind/editor` 外部 SDK 契约**：所有新增 SSE 事件（`intent_spec` / `clarify` / `outline_draft`）均设为可选、向后兼容；**不推翻重做 `map_patch` 协议**，通过将 `60ms` 整树重发改为 `150–250ms` 且仅变更时推送，零破坏性降低 70%+ 流量。
3. **单网关默认可用，快模型可选增强**：不强制要求第二家模型供应商密钥；新增可选环境变量 `PRO_ROUTER_MODEL`（未配置时自动复用 `PRO_LLM_MODEL` 的短输出配置），保持部署运维极简。
4. **Tier B 澄清不改配额表结构**：`ai_usage_daily.request_count` 为整数列，澄清回合不搞小数折算——采用**不扣用户每日 Pro 额度 + 账号级轻限流**（如每分钟 10 次），避免用户因舍不得额度而跳过澄清。
5. **请求体上限适度放宽 + 前端切段**：前端将粘贴长文按段提取为最多 24 段精炼 `sourcePassages`（约 20–32 KiB），将 `/api/ai/stream` 请求体上限从 `64 KiB` 适度放宽至 `96–128 KiB` 即可，兼顾长文溯源与 Worker 内存/成本安全。
6. **严格遵守生产部署红线**（`docs/DEPLOYMENT.md`、`docs/STRATEGY_AND_ARCHITECTURE_BLUEPRINT_2026-12-04.md`）：P0/P1 阶段不在 `wrangler.jsonc` 引入未在生产账号预建的强制 DO/R2/KV 绑定；新架构变更必须通过 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm run build:ci`、`pnpm run test:packages` 全套门禁。

---

## 四、分阶段实施路线图与验收标准（Impact-vs-Effort Roadmap）

### Phase P0：立竿见影止血与直击痛点（约 1.5–2 周，高影响 × 低投入）

| 编号 | 优化项 | 归属模块 | 核心改动点 |
|---|---|---|---|
| **P0-1** | **修复首页多行散文误判大纲 + 打通长文 `sourcePassages` 喂料** | `apps/web/src`、`packages/editor` | 升级 `WorkspaceApp.tsx:765-774` & `outline.ts:31-65` 为 Input Intent Detector：区分严格缩进大纲（提供“留原结构 / AI 提炼”切换）与多段自然语言笔记；客户端将长文切片封装为带行号 `locator` 的 `sourcePassages` 传入 `executeRemoteAiStream`，激活沉睡的 `EvidenceDrawer`；`/api/ai/stream` 上限放宽至 `96–128 KiB`。 |
| **P0-2** | **解耦 Tavily 前置强耦合** | `apps/web/worker` | `ai.ts:120-131` 移除 `TAVILY_API_KEY` 强制可用门禁；`ai-search.ts` 改为条件触发（按需联网）；无 Key/超时/满额时优雅降级继续生成并向前端发出 `step` 提示，彻底消除 503 硬阻断；顺手同步 `docs/AI_STREAM_LIMITS.md:3`（10s→12s）。 |
| **P0-3** | **场景框架 Prompt + 补全 6 个节点动作 Prompt + 打通 AI→Core 表达通道** | `packages/ai`、`apps/web/worker` | 为 `generate_map` 按 `goalArchetype` 拆出专属结构框架 Prompt；为 `expand/tasks/summarize/cluster/elaborateNote/restyle` 补齐各自质量规则；扩展 `AiMindmapStreamSchema` / `sanitizeAiMindmapPartial` / `reconcileStreamingTree` 支持 `indented`、2×2 `matrix`、11 套配色、`note`、`callout`、`markers`（修复死字段）与 `citations`；放宽 `map_patch` 节流至 150–250ms 变更触发。 |
| **P0-4** | **流式 Auto-Fit 视角 + 确定性单步 Undo + 失败重试/回填** | `packages/editor`、`packages/core` | 修复 `HybridCanvas.tsx:239-259` 在流式生成期间按需平滑居中（用户手动拖拽即让权）；为同 `generationId` 提供显式 Undo 事务边界，不再受 600ms 窗口切割；修复 `AiChatPanel.tsx:856-864` 旧消息误撤；AI 失败/停止提供「重试 / 编辑原输入 / 降级继续 / 接着补全 / 一键清空回退」。 |
| **P0-5** | **高危残余细节收口** | `packages/core`、`apps/web` | 补齐 `sharing.ts:202,253,255,303` 的 `deleted_at IS NULL`；补全 `metrics.ts:4-29` 遗漏的 6 组路由模板；修复 `loro-adapter.ts:881-882` 默认枚举（`"bilateral"/"balanced"`）；修复 `fidelity.ts:120-124` OPML 任务保真文案（或给 `opml.ts` 补读写）；修复 `WorkspaceCommandK.tsx:231-252` 跨图命中键盘导航；同步修正 `README.md:34-36` 与代码一致。 |

**Phase P0 验收标准（DoD）**：
- 粘贴 3 段自然语言/会议纪要不再被强转畸形大纲，且能一键切换「AI 提炼（带 `EvidenceDrawer` 溯源）/ 保留原大纲」；
- 无 `TAVILY_API_KEY` / Tavily 超时 / 月额度满载情况下，非强联网建图成功率 100%，不再返回 503；
- `generate_map` 输出真正包含 `note`/`callout`/`markers`/`citations` 及合理布局；单次流式生成自动完整居中且严格 1 步 Undo；
- 全量门禁 `pnpm lint && pnpm typecheck && pnpm test && pnpm run build:ci && pnpm run test:packages` 全部通过。

---

### Phase P1：高精度意图闭环 + 编辑器工艺 + Core 结构跃升（约 3–5 周，高影响 × 中投入）

| 编号 | 优化项 | 归属模块 | 核心改动点 |
|---|---|---|---|
| **P1-1** | **Intent Router + 三档自适应澄清/假设胶囊 + 生成后 Pivot Chips + 意图持久化** | `packages/ai`、`packages/core`、`packages/editor`、`apps/web` | 上线 Stage 1 `Intent Router`（`MindmapIntentSpec`）与 Tier A（可见假设胶囊）/ Tier B（≤2 题 3 秒极速澄清，不扣每日配额）/ Tier C（可编辑 `outline_draft` 骨架确认卡）；首页增设零阻力单行意图芯片（目标/结构/颗粒度）；画布生成完毕呈现 3–4 个一次性 Pivot Chips；在 `MindmapSheet` 持久化可选 `intent?: SheetIntentProfile`；启用 Strict JSON Schema（支持自动回退）与 Stage 3 质量校验护栏。 |
| **P1-2** | **编辑器工艺（Craft）与移动端体验跃升** | `packages/editor`、`apps/web/src` | 新增节点悬浮微型快捷条（`+ 子主题 / ✨ AI 魔棒 / ☑ 任务 / 📝 备注直编浮窗 / ⋯ 菜单`，同时打通移动端触控入口）；用 Radix Dialog / 内联 Popover 清零全仓 **13 处**原生 `window.confirm`/`window.prompt`（超链接支持 `url`/`topic`/`mapTopic` 三 Tab，节点联系升级为点击目标节点连线）；修复暗色模式亮色编辑浮条（`TopicEditor.tsx:111`）与删除焦点跳回父/兄弟节点；优化 Spatial Diff（布局防碰撞 + 单子节点勾选 + 二次修改默认开启）；盘活 14 套内置模板浏览入口与首页直接导入；顶栏降噪（收拢低频/危险操作）；移动端 AI 面板改为可拖拽半屏 Bottom Sheet。 |
| **P1-3** | **Core 结构表达力与保真度升级** | `packages/core`、`packages/ai` | 扩展 `task` 多字段（`in_progress`/`blocked`/`priority`/`owner`/`dueDate`/`progress`，向后兼容）；新增轻量节点 `properties`（上限 8 项）；升级 `matrix` 为真二维动态多列/表头、`treeTable` 为带列头与属性对齐表、`timeline` 支持方向切换与阶段跨度；升级 `relationship` 语义类型/箭头与**边界端口路由**，为 `LayoutEdge` 增加可选条件边标签；实现 `summary.brace` 4 样式真渲染；支持 `generate_map` 流尾批量落盘 `summaries`/`boundaries`/`relationships`；补齐 `xmind.ts`、`svg-serializer.ts`、`diff.ts`、`brief-compiler.ts` 保真缺口；为 `@loomind/editor/styles.css` 评估隔离 Preflight 避免污染 SDK 宿主。 |

**Phase P1 验收标准（DoD）**：
- 短模糊词（如“增长”“出海”“架构评审”）稳定触发 ≤2 题极速澄清或可见假设胶囊，生成后 Pivot Chips 支持 1-Click 换视角/换结构/调粒度；
- 决策对比、路线图、SOP 等典型意图能真实渲染带 `properties`/`task`/`note`/`citations`/`relationships` 的对型布局（真多列矩阵/带表头树表/时间轴/鱼骨）；
- 全仓 `window.confirm` / `window.prompt` 清零；移动端可流畅完成节点编辑、AI 追问与菜单操作；
- 外部仅实现旧 SSE 协议的 `@loomind/editor` 宿主消费者测试（`pnpm run test:packages`）无破坏性回归。

---

### Phase P2：可度量护城河与规模化基础设施演进（持续 / 3–4 周，高影响 × 高投入）

| 编号 | 优化项 | 归属模块 | 核心改动点 |
|---|---|---|---|
| **P2-1** | **离线意图评测体系（Eval）+ 零 PII 线上意图遥测闭环** | `evals/ai-intent/`、`apps/web/worker/metrics.ts` | 构建 **80–100 题中英双语黄金评测集**（覆盖极短模糊词、明确排期、决策对比、长文纪要 3k–15k 字、故障复盘、多轮局部修改、跨语言、Prompt 注入 8 类场景）；落地双层自动评分（CI 确定性约束检查 + 发版前 LLM-as-a-Judge 5 维 Rubric）；在 `metrics.ts` 扩展零 PII 意图质量指标（`intent_archetype`、澄清跳出率、30s 生成撤销率、手动换布局率、Spatial Diff 采纳率）。 |
| **P2-2** | **实时协作与客户端存储规模化演进** | `apps/web`、`packages/core` | 在生产账号审批并配置后分步启用：Per-Map Durable Object（WebSocket Hibernation，将协同延迟从 2s+ 压至 <50ms 并去 33% Base64 开销）；独立媒体外置对象存储（激活 `InlineAsset.externalUrl`，打破 4 MiB 文档与多图限制）；客户端 `persistence.ts` 拆分为 IndexedDB v3 `map_meta` + `map_blobs`，将 `ai-chat.ts` 从 5 MiB `localStorage` 迁入 IndexedDB；基于升级后的 `diff.ts` 实现分支级三方冲突合并。 |

**Phase P2 验收标准（DoD）**：
- 100 题双语 Eval 集接入发版前回归流水线：意图与结构分类准确率 **≥ 90%**、硬约束满足率 **≥ 95%**、标题超长率 **< 5%**、引用 URL **零捏造**；
- 线上建立「30s 生成撤销率」「手动换布局率」「Spatial Diff 采纳率」基线并持续可观测优化；
- 协同与存储升级严格按 `docs/DEPLOYMENT.md` 分步灰度并具备完整回滚快照。

---

## 五、推荐的下一步切入顺序

如果要以最高 ROI 迅速拉开产品体感差距，建议按以下顺序连续落地 3 个独立 PR：
1. **PR-A（P0 意图止血包）**：修复首页多行散文误判大纲 + 接通长文 `sourcePassages` + 解耦 Tavily 强制搜索与降级 + 补齐场景框架 Prompt / 6 节点动作 Prompt / `markers`·`note`·`callout`·`citations` 落盘。
2. **PR-B（P0 体验与收口包）**：流式 Auto-Fit 居中 + 确定性单步 Undo + AI 重试/停止恢复 + 4 处软删过滤 / `metrics.ts` 路由 / `loro-adapter` 枚举 / `WorkspaceCommandK` 键盘导航 / `README` 对齐。
3. **PR-C（P1 意图识别核心闭环）**：上线 `MindmapIntentSpec` + `Intent Router` + 首页零阻力意图芯片 + Tier A/B/C 自适应澄清/骨架确认 + 生成后 Pivot Chips + `MindmapSheet.intent` 持久化。
