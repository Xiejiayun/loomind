# Loomind 产品愿景、核心优势与战略全景（2026-12-11）

> **源码核对基线**：`main @ a1442f7`（涵盖 `@loomind/core`、`@loomind/ai`、`@loomind/editor`、`apps/web`、29 个 D1 迁移、`evals/ai-intent` 与 CI/发布流水线）
> **文档性质**：基于当前真实代码资产与产品战略对齐访谈整理而成的统一北极星文档，明确回答 **「我们到底要做什么」「我们的真实护城河在哪里」「当前有哪些隐性断点」「我们还能做什么」** 以及 **「未来 3–6 个月怎么打」**。

---

## 一、战略定锚：我们到底要做什么？

### 1.1 一句话定位（North Star）

**Loomind 是 AI 时代面向一线知识工作者与小团队决策者的「可验真研究与结构化决策工作台」（Research → Structure → Pitch/PRD）。**

它跳出“传统静态导图软件”和“只读 AI 对话工具”的双重泥潭，把**「多源证据搜集（私有材料 + 实时公网）→ 多结构空间化思考（人机 Spatial Diff 共写）→ 可溯源交付（Pitch v2 演示稿 / PRD / 决策备忘录 / 交互式 Web 简报）」**压缩进一个零安装、多人可协作、外部 AI Agent 可双向读写的活体图谱工作台。

| 赛道 | 代表产品 | 优势 | 结构性天花板 | Loomind 的错位代差 |
| --- | --- | --- | --- | --- |
| **传统专业导图** | Xmind、MindNode、MindMeister | 键鼠编辑手感、布局成熟、桌面离线稳定 | “画完即死”的封闭文件；AI 改图黑盒不可审查；节点与证据原件断链；无外部 Agent 双向协议 | **活体证据图谱 + Spatial Diff 空间审查 + 一图编译 PPTX/PRD + 开放 MCP 协议** |
| **AI 研究与对话工具** | NotebookLM、ChatGPT、Perplexity | 长材料综合、联网检索、自动附引文 | 导图视图只读不可精修；输出沦为线性万字长文；缺乏多结构混排与高质汇报交付 | **可精修的 9 种专业结构混排 + 人机协同编辑 + 原生可编辑 PPTX 与文稿编译** |
| **自由白板 / 视觉卡片库** | Miro、Heptabase、Excalidraw | 无限画布自由度、卡片互联、社区生态 | 缺乏极速键盘树形大纲录入与强结构自动排版；难以直接产出标准化决策交付物 | **键盘优先 + 强结构自动布局 + 零水印专业输出 + Open-Core 三包 SDK** |

### 1.2 核心战略决策矩阵（已对齐）

| 战略维度 | 明确选择 | 对应推论与执行红线 |
| --- | --- | --- |
| **终极形态与重心** | **双引擎并行（SaaS Web 主力 > Open-Core SDK 生态）** | Web SaaS 负责跑通 PMF、用户留存与商业变现；`@loomind/core` / `ai` / `editor` 作为 MIT/Apache-2.0 免费开源 SDK 建立开发者心智、社区背书与自然导流 |
| **第一种子用户群** | **一线知识工作者与小团队决策者**（PM、咨询/战略、研发负责人、教研与独立研究者） | 所有默认体验、首页范例、模板与营销语言，均服务于「调研搜证 → 结构拆解 → 评审汇报」真实工作流，而非面向泛学生或纯画图爱好者 |
| **核心 Hero Workflow** | **AI 研究到决策交付闭环**（Research → Structure → Pitch/PRD） | 取代 NotebookLM 的“只读感”与 Xmind 的“静态感”：强制证据溯源 + Spatial Diff 共写 + 可验真 Pitch v2 与文稿编译 |
| **输入侧战略** | **私有资料 + 实时公网“双源证据图谱”** | 必须恢复并升级自有资料输入（PDF / 长文档 / 会议纪要 / URL），与现有 GPT+Grok 强制联网搜证并行，实现“私有材料为锚、公网事实补全、出处可追溯” |
| **目标市场** | **海外市场优先（English-first / Global）** | 天然契合现有技术栈（Google OAuth + Cloudflare 全球边缘 + GPT/Grok/Gemini + 10 国语言）；官网叙事、案例库、Pricing、发布渠道（Product Hunt / X / HN / Reddit）全部以英文为第一视角 |
| **商业化节奏** | **渐进式 Freemium（先验证留存与付费意愿）** | 基础编辑、9 大结构、无水印导出（SVG/PNG/PDF/XMind/MD/OPML）与基础分享**永久免费**；按深度多模型 AI 研究额度、私有资料容量、高级 Pitch/文稿编译、团队权限与 MCP 高配额收取 Pro/Team 订阅 |
| **未来 3–6 个月主战场** | **打通「最小闭环与增长冷启动」** | 在保持 Cloudflare Workers + D1 零固定月租的前提下，优先拆除增长阻塞（免登录试用、登录摩擦）、补齐双源输入、将沉睡的高价值功能串成直觉工作流 |

### 1.3 战略定力：明确「现在不做」的事

1. **不做重型甘特图 / 完整项目管理（Jira / Linear / Xmind Gantt 替代品）**：保留轻量任务状态与交付物导出，聚焦“思考、对齐与决策”，避免被复杂排期引擎拖垮体验。
2. **不做多端原生客户端（Electron / Swift / Flutter）**：坚持 Web-First + 本地 IndexedDB/Loro 离线优先 + 移动端可读/轻改，不分散研发精力维护多端壳。
3. **不做泛自由白板（Miro / FigJam）**：死守强结构引擎与键盘极速录入的护城河，不稀释核心品类心智。
4. **不用“导出水印”惩罚免费用户**：免费用户的精美无水印导图和公开 Web 简报本身就是最强的 PLG 病毒传播媒介。
5. **不提前重构昂贵或重运维的云基建**：在真实并发触及瓶颈前，不强行引入高固定月租服务；所有架构升级均沿用现有 D1 + 可选 R2/KV 渐进绑定模式。

---

## 二、代码级家底盘点：我们的真实优势与护城河在哪里？

Loomind 远非概念 Demo，而是一套工程完整度极高、测试与 CI 体系严密的全栈资产。以下优势**全部已由当前主干源码兑现**，构成竞品短期内难以复制的五道护城河：

### 护城河 1：无头强类型命令代数 + 细粒度 Movable-Tree CRDT 引擎（`@loomind/core`）
- **表现力远超普通树结构**：[`packages/core/src/model/document.ts`](../packages/core/src/model/document.ts) 完整定义了一等公民数据模型——包括 9 种布局结构、分支级混排、TipTap 确定性富文本、4 态任务（`todo | in_progress | done | blocked` + 优先级/负责人/日期/进度）、最多 8 项结构化属性（`TopicProperty`）、条件边标签（`edgeLabel`）、语义关系线（`depends | blocks | supports | contradicts | relates`）、节点级溯源（`TopicProvenance` + `TopicCitation`）、画布级意图持久化（`SheetIntentProfile`）、跨图双链（`href.kind = "mapTopic"`）、以及 Pitch v2 中间表示（`PitchDeckV2`）。
- **人类、协作者、站内 AI、外部 Agent 共用同一条无冲突写入通道**：通过 [`packages/core/src/store/commands.ts`](../packages/core/src/store/commands.ts) 与 [`packages/core/src/store/loro-adapter.ts`](../packages/core/src/store/loro-adapter.ts) 的细粒度 Loro Movable-Tree CRDT（字段级写入 + 单图分条存储 + 事务合并），确保所有修改天然可撤销、可 Diff、可跨端合并。
- **单画布 9 种分析结构多态混排**：[`packages/core/src/layout/structures/`](../packages/core/src/layout/structures/) 将树拓扑与布局算法彻底解耦，支持同一画布内混合使用 Mind Map、Logic Chart、Org Chart、Brace Map、Indented List、Timeline、Fishbone、Tree Table、Matrix，配合自研 `flextree-fast`、RBush 空间裁剪、几何缓存与原生矢量 SVG/中文嵌字 PDF 序列化。

### 护城河 2：多模型编排 + 强制可验真联网搜证 + 离线 Eval 体系（`@loomind/ai` + `apps/web/worker`）
- **三模型协同分工与零云费架构**：[`apps/web/worker/ai-providers.ts`](../apps/web/worker/ai-providers.ts) 与 [`apps/web/worker/ai-search.ts`](../apps/web/worker/ai-search.ts) 已实现 `Gemini`（极速 Stage 1 意图路由拆词）+ `GPT`（权威网页强制 `web_search_preview` 主搜 + 主图流式生成）+ `Grok`（并行非阻塞真图搜寻 + X 实时动态 + Multi-Model Council 思辨与 Red Team 反向质检），且具备防伪造图片 URL 护栏与失败自动退额度机制。
- **四阶段意图识别与质量门禁**：[`packages/ai/src/intent.ts`](../packages/ai/src/intent.ts) 与 [`packages/ai/src/quality.ts`](../packages/ai/src/quality.ts) 支持 9 大目标原型（决策对比、执行计划、根因分析、系统拆解等）、自适应澄清（Tier A/B/C）、骨架大纲审阅、生成后自动质检与一键转向（Pivot Suggestions）。
- **罕见的确定性 AI 意图评测集**：[`evals/ai-intent/`](../evals/ai-intent/README.md) 内置 93 条中英双语黄金样本（覆盖 9 类场景含对抗样本）+ 离线确定性回归 + 5 维度 LLM-as-a-Judge 门禁，这是绝大多数 AI 导图竞品完全缺失的工程壁垒。

### 护城河 3：Spatial Diff 空间审查 + 证据溯源 + 一图多态编译交付
- **Cursor 级画布空间 Diff**：[`packages/editor/src/canvas/SpatialDiffLayer.tsx`](../packages/editor/src/canvas/SpatialDiffLayer.tsx) 实现了防碰撞的世界坐标幽灵预览层，支持按分支甚至按单个子节点勾选 **Accept / Reject**，让 AI 修改从“黑盒覆盖”变成“可审查的代码 Diff 体验”。
- **Pitch v2 演示引擎与多格式交付**：[`packages/core/src/pitch/`](../packages/core/src/pitch/schema.ts) + [`packages/editor/src/pitch/`](../packages/editor/src/pitch/pptx-export.ts) 支持 6 大汇报场景、13 种内容驱动版式原型（含 KPI Scorecard、2×2 象限、对比矩阵、时间轴、证据引文、局部导图聚光灯）、区分 `source / synthesis / placeholder` 认识论标签，并能直接导出带原生可编辑表格与 Excel 图表的 16:9 `.pptx`。
- **结构化文稿编译与保真契约**：[`packages/core/src/io/brief-compiler.ts`](../packages/core/src/io/brief-compiler.ts) 可一键编译 PRD、决策备忘录、会议纪要（自动带上属性对比表、任务与引用）；[`packages/core/src/io/fidelity.ts`](../packages/core/src/io/fidelity.ts) 在导出前透明告知各格式保真边界。

### 护城河 4：原生跨图知识复利 + 双向 MCP Agent 协议
- **零外部向量库成本的跨图知识网络**：[`apps/web/worker/knowledge.ts`](../apps/web/worker/knowledge.ts) 基于 Cloudflare D1 外置内容 Trigram FTS5 + 权限隔离增量同步，实现毫秒级跨图搜索、节点双链与反链查询，并可将历史工作区知识注入 AI 对话。
- **开箱即用的外部 Agent 接口**：[`packages/ai/src/mcp/server.ts`](../packages/ai/src/mcp/server.ts) + [`apps/web/worker/agent-api.ts`](../apps/web/worker/agent-api.ts) + [`scripts/loomind-mcp.mjs`](../scripts/loomind-mcp.mjs) 完整打通了个人 API Token、`/api/v1/maps/*` 外部命令与评审读写接口及标准 JSON-RPC MCP Server，让 Claude Code / Cursor / Codex 可以直接成为画布上的“协作者”。

### 护城河 5：极低运维成本的边缘全栈 + Open-Core 独立三包 SDK
- **零固定月租、全球低延迟**：全栈跑在 Cloudflare Workers + D1（已内置 content-addressed gzip `content_blobs`、可选 R2/KV 无缝卸载、Read Replication 会话与 Cron GC），具备极高的毛利空间与抗风险能力。
- **工业级 SDK 分发与质量门禁**：[`packages/core`](../packages/core/package.json)、[`packages/ai`](../packages/ai/package.json)、[`packages/editor`](../packages/editor/package.json) 严格隔离且预编译样式作用域（`.lm-editor-theme` 不污染宿主）；[`scripts/test-packages.mjs`](../scripts/test-packages.mjs) 在工作区外真实打包、安装 tarball 并用 Chromium 验收，配合每日 npm 预发布流水线与 10 国语言 i18n，随时具备全球分发能力。

---

## 三、清醒诊断：当前代码与战略目标之间的 7 大隐性断点

尽管工程能力极强，但从**「海外知识工作者冷启动 + 研究到交付闭环 + Open-Core 双引擎」**的视角审视现有代码，存在 7 处致命的“好东西被藏起来 / 关键一环断掉”的断点：

| 断点编号 | 症状与代码证据 | 对战略目标的直接伤害 |
| --- | --- | --- |
| **GAP-1：零门槛试用通道被移除，冷启动流失极高** | [`apps/web/src/App.tsx`](../apps/web/src/App.tsx#L130-L135) 已将 `/try` 重定向回 `/app`（强制登录）；登录页串联「Turnstile 挑战 → Google OAuth」两重门禁。 | 海外 Product Hunt / X / HN 流量点进 Landing 后，无法在 10 秒内亲手体验画布交互、AI 结构化生成或 Pitch 预览，首日转化率会断崖下跌。 |
| **GAP-2：私有资料输入源被移出主链路，“双源证据图谱”缺半壁江山** | [`README.md`](../README.md#L55) 明确记录独立网页/文本附件导入器已被移除；当前 [`home-composer.ts`](../apps/web/src/home-composer.ts) 仅靠纯文本框粘贴（上限 24,000 字）提取 `sourcePassages`，无 PDF / Markdown / 长文档 / URL 证据池管理。 | 知识工作者真实工作往往始于“手头已有的 PDF 研报 / 访谈记录 / PRD / 网页链接”。缺少私有材料证据池，`EvidenceDrawer` 与 Pitch v2 证据页的威力被削减一半。 |
| **GAP-3：核心差异化功能（Spatial Diff、Pitch v2、文稿编译、模板）发现成本过高** | 首页与 Landing 仍主要围绕“画图/变结构”讲故事（[`LandingShowcase.tsx`](../apps/web/src/LandingShowcase.tsx) 仅演播 `weave / dialogue / morph` 三幕）；`Spatial Diff`、`Red Team`、`Pitch v2 评审模式`、`PRD/决策备忘录编译` 与 `14 套内置模板` 藏在深层菜单中，没有组成连贯的引导式主流程。 | 用户进来看见的是“又一个 AI 思维导图工具”，根本不知道 Loomind 能做空间审查、反向质检、有据可查的 PPTX 和决策备忘录。 |
| **GAP-4：外部 MCP 接入门槛过高，只适合仓库开发者** | [`apps/web/src/McpConnectDialog.tsx`](../apps/web/src/McpConnectDialog.tsx#L118-L133) 生成的配置片段是 `command: "node", args: ["scripts/loomind-mcp.mjs"]`——要求用户先 clone 整个 monorepo 仓库！ | 普通 Claude Desktop / Cursor / Claude Code 用户无法通过 `npx -y @loomind/mcp` 或 Remote Streamable HTTP MCP 一键接入，MCP 生态飞轮转不起来。 |
| **GAP-5：商业化与成本防线尚未真正立起来** | [`apps/web/worker/plans.ts`](../apps/web/worker/plans.ts#L62-L70) 中 `features` 全部硬编码 `true`；[`wrangler.jsonc`](../apps/web/wrangler.jsonc#L23) 默认 `AI_PRO_DAILY_LIMIT=100` 且每轮强制触发 GPT 联网搜证 + Grok 并行搜图，同时尚未接入 Stripe / LemonSqueezy 订阅回调与账单页。 | 一旦海外流量起量，高成本多模型联网搜索可能瞬间击穿个人钱包；同时即便用户想付费，也没有自助升级通道。 |
| **GAP-6：海外品牌叙事、域名与分享增长飞轮缺位** | 生产域名仍挂在个人二级域名 `loomind.jeremyxie.com`（[`wrangler.jsonc`](../apps/web/wrangler.jsonc#L19)）；公开只读链接 `/view/:id` 仅是被动阅读页，缺乏「Fork / Open in Loomind」「交互式三视角（导图/大纲/简报）」「SEO 精选公开图谱广场」。 | 缺乏独立品牌信任感，且高质量的公开决策导图与研究简报没有转化为持续的自然搜索流量和裂变获客。 |
| **GAP-7：SDK 开源发布与社区文档尚未“正式亮剑”** | `packages/core` / `ai` / `editor` 版本仍停在 `0.1.0` 且依赖手动首发起步（[`packages/AGENTS.md`](../packages/AGENTS.md)）；缺少英文版 `README`、Interactive Storybook / Live Playground、以及清晰的 Open-Core 许可证声明（MIT/Apache-2.0）。 | 第二引擎（开发者生态）还停留在仓库内部资产，没有在 GitHub / npm / Hacker News 形成可见的技术势能。 |

---

## 四、全景推演：基于现有架构，我们还能做什么？

围绕**「研究 → 结构 → 交付」主闭环**与**「SaaS + Open-Core SDK」双引擎**，梳理 Loomind 可拓展的四大方向与具体机会池（按投入产出比与战略贴合度分级）：

### 方向 A：强化「双源证据研究引擎」（让 Loomind 成为“可编辑的 NotebookLM + Perplexity”）
1. **[P0] 轻量私有证据池（Source Dock）**：在导图侧边/创建器支持拖入 PDF、Markdown/TXT、网页 URL（经 Worker 安全抓取清洗）与音频转写文本；所有材料切分为带页码/行号/URL 的 `SourcePassage` 持久关联到导图，支持勾选“仅基于私有材料 / 私有材料 + 公网补证”双模式。
2. **[P1] 证据覆盖率与可信度体检仪**：利用已有 `TopicProvenance` 与 `Red Team (critique)` 能力，在画布顶栏一键高亮“有原文支撑（绿） / AI 综合推理（蓝） / 无依据假设（琥珀）”三态覆盖率，一键发起针对性补证或质检。
3. **[P1] 多模型思辨对比视图（Council Debate）**：将后端已支持的 `councilMode`（GPT + Grok 对抗思辨）升级为可视化辩论卡片，在决策矩阵或关键分支旁直接给出“正方论据 vs 反共识质疑”，一键采纳进画布。
4. **[P2] 浏览器 Web Clipper 扩展**：一键把正在读的网页文章、论文、X 帖子或选中段落，带原文锚点推送到指定 Loomind 导图的证据池或浮动主题。

### 方向 B：打穿「一图多态交付工作室」（让每张导图直接产出现成工作成果）
1. **[P0] 交互式 Web 简报发布页（Interactive Brief / Deck）**：升级 `/view/:id`，支持观众在**导图 / 大纲 / Pitch 演示模式**三视角自由切换，点击节点即可拉开只读 `EvidenceDrawer` 查验出处，底部带优雅的 `Built with Loomind · Duplicate as template` 病毒增长入口。
2. **[P0] Pitch v2 产品评审与决策演示闭环**：把已实现的 13 种版式、`source/synthesis/placeholder` 认识论标签与原生 `.pptx` 导出打通成主工具栏显性入口，增加「改稿回写导图」「导出前缺口清单检查」与英文高管模板皮肤。
3. **[P1] 可编辑文稿编译器 2.0**：扩展 `brief-compiler.ts`，除 PRD、Decision Memo、Meeting Minutes 外，新增 **RFC / Architecture Spec、Competitive Teardown、Study Guide**，支持一键复制到 Notion / Linear / Google Docs / Slack（保留 Markdown 表格、任务和引文脚注）。
4. **[P2] 异步讲解录音 / Talktrack 简报**：允许作者在 Pitch 模式下逐页录制 30 秒语音旁白并随公开链接分享，让远程小团队无需开会即可异步评审决策方案。

### 方向 C：引爆「AI Agent 时代的可视化协作层」（MCP + 外部工作流集成）
1. **[P0] 零配置分发 MCP Server**：发布独立 CLI 包 `@loomind/mcp`（支持 `npx -y @loomind/mcp`）并同步支持 Cloudflare Worker 托管的 **Remote Streamable HTTP MCP**（OAuth / Bearer Token 一键连接），直接覆盖 Claude Desktop、Claude Code、Cursor、Windsurf、Codex 与 ChatGPT Connectors。
2. **[P1] Agent 写图进入 Spatial Diff 审查流**：当外部 Agent 通过 `/api/v1/maps/:id/commands` 修改导图时，允许选择“写入待审查提案”而非直接覆写，让用户在画布上像 Review PR 一样审查 AI Agent 画的架构图或调研图。
3. **[P1] 双向任务与文档连接器**：轻量打通 Linear / GitHub Issues / Notion（通过单向导出或 Webhook/MCP），把导图中标有 `task` 与 `owner` 的行动项一键同步到执行系统，而不必自己重造项目管理软件。
4. **[P2] 跨图主题合成（Multi-Map Synthesis）**：利用已有 D1 Trigram FTS5 跨图检索与双链反链，允许用户选中同一工作区的 3–5 张历史调研导图，一键综合生成一张“季度战略总览图”或“综合 Pitch”。

### 方向 D：放大「Open-Core 开发者生态 & 全球化 PLG 飞轮」
1. **[P0] `@loomind/*` 正式开源首发与 Live Playground**：以 MIT/Apache-2.0 正式发布 `@loomind/core`、`@loomind/ai`、`@loomind/editor` 到 npm `latest`；提供零后端的在线嵌入式 Playground、10 行代码集成文档（重点面向 AI Chat App、知识库、教育产品、Agent IDE 开发者——“给你的 AI 应用加上可编辑思维导图与 Spatial Diff 画布”）。
2. **[P0] 公开精选案例库（Gallery / Showcase SEO）**：面向海外高频决策场景（如 *AI Agent Architecture Comparison, SaaS GTM Launch Plan, Postmortem RCA, Series A Pitch Prep*），提供 15–20 张带真实联网溯源与 Pitch 演示的交互式公开样板图，既服务 SEO 自然流量，又可直接点击 `Remix` 秒进体验。
3. **[P1] 无摩擦 Sandbox 试用 + 无缝转正**：恢复 `/try` 交互沙箱（或首页直接可交互画布），无需登录即可完整体验 9 种结构、14 套模板、导入 `.xmind`/`.md`、体验 Pitch 预览，甚至免费试用 1–2 次轻量 AI 生成（由 Turnstile + IP 限流保护），保存云端或深度研究时再丝滑触发 Google 登录并复用现有 `try-handoff.ts` 无损接管草稿。
4. **[P2] 架构弹性演进（按真实规模触发）**：当单图协作并发或大图媒体成为真实痛点时，再按既定预留接口无痛切换：**Cloudflare R2**（代码已在 `content-storage.ts` 预留 `env.CONTENT_BUCKET`）打破 4 MiB 限制；**Cloudflare Durable Objects + WebSocket** 替换 2s HTTP 轮询实现亚 50ms 实时光标与 Follow-Me 演示。

---

## 五、3–6 个月分阶段实施路线图（执行剧本）

坚持**“零固定月租、小步快跑、每阶段有明确外部里程碑”**的原则，分三幕推进：

### 第一幕（Month 1–2）：冷启动闭环 & Hero Workflow 显性化
> **核心目标**：让任何一个海外陌生访客在 **60 秒内** 亲手跑完“输入问题/材料 → 生成带溯源的结构化导图 → Spatial Diff 微调 → 一键看 Pitch 简报”。

- **1. 拆除冷启动门禁**
  - 上线免登录交互沙箱（`/try` 或首页直达），开放完整编辑器、14 套模板、`.xmind/.md` 导入与 1–2 次受限 AI 试玩；登录后自动同步云端。
  - 登录方式在 Google OAuth 外评估补充 GitHub OAuth / Magic Link（降低海外开发者与企业邮箱用户门槛）。
- **2. 补齐“私有资料 + 公网”双源证据输入**
  - 在首页 Composer 与画布侧栏恢复轻量化 **Source Dock**：支持拖入 PDF（客户端文本层提取 + 页码定位）、Markdown/TXT 与 URL（服务端安全抓取），将解析出的 `sourcePassages` 接入现有 `EvidenceDrawer` 与 AI 上下文。
  - 提供清晰开关：`Sources Only`（严格基于私有材料）/ `Sources + Live Web`（私有材料 + 实时公网补证）。
- **3. 重塑官网与编辑器第一印象（English-first）**
  - 升级 [`LandingShowcase.tsx`](../apps/web/src/LandingShowcase.tsx) 的演播脚本与文案：从“画图三幕”升级为 **「1. Dual-Source Research（搜证建图）→ 2. Spatial Diff & Red Team（空间审查与反共识质检）→ 3. Grounded Pitch & PRD（可验真 PPTX/决策稿交付）」**。
  - 在编辑器主工具栏与右键菜单显性化 **Spatial Diff 开关（对局部修改默认开启）**、**Evidence 溯源角标**、**Pitch Studio** 与 **Export Brief（PRD / Memo）**。
  - 启用独立品牌域名（如 `loomind.app` / `loomind.ai`），做好英文 OG 元数据与基础文档页。

### 第二幕（Month 3–4）：生态破圈（Open-Core SDK + MCP）& 病毒传播飞轮
> **核心目标**：用开发者生态与公开交互简报撬动第一波免费自然流量，验证留存与高频工作流。

- **1. `@loomind/*` 开源首发 + `@loomind/mcp` 零配置分发**
  - 完成 `@loomind/core`、`@loomind/ai`、`@loomind/editor` 正式 npm `latest` 发布与英文开发者文档、在线 Playground。
  - 发布独立包 `@loomind/mcp`（支持 `npx -y @loomind/mcp`）并上线 Remote MCP 端点；更新 [`McpConnectDialog.tsx`](../apps/web/src/McpConnectDialog.tsx) 提供 Claude Desktop / Claude Code / Cursor 一键复制配置。
- **2. 公开交互式简报与 Gallery 案例广场**
  - 升级 `/view/:id` 为 **导图 / 大纲 / 简报三视角** + 只读证据抽屉 + `Duplicate & Edit in Loomind` 转化按钮。
  - 制作 15–20 个高含金量英文行业样板图（Product Strategy、Tech Architecture RFC、Competitive Analysis、Root Cause Postmortem 等），建设 SEO 案例页。
- **3. 成本控制与分层额度治理（为变现铺路）**
  - 精细化 AI 调用成本：区分**轻量模型直出**（免费层 / 简单脑暴与局部扩写）与**多模型强制联网搜证 + Grok 搜图/思辨**（Pro 深度研究模式），避免每次简单编辑都烧昂贵多模型搜证。
  - 补全 [`worker/metrics.ts`](../apps/web/worker/metrics.ts) 路由白名单与意图级质量指标（AI 接受率、撤销率、Pitch 导出率、次日/7 日留存）。
- **4. 社区冷启动发布**
  - 先发 **Show HN / Reddit / X（开发者侧）**：以「开源 React + Loro CRDT + 9-Layout 思维导图 SDK + Spatial Diff + MCP Server」打穿技术口碑。
  - 随后发 **Product Hunt（终端用户侧）**：以「Research → Structure → Grounded Pitch & PRD」面向 PM / 创始人 / 咨询群体引爆 SaaS 获客。

### 第三幕（Month 5–6）：商业化闭环 & 团队深度留存
> **核心目标**：验证付费意愿，跑通自循环收入，并按真实用户瓶颈升级底座。

- **1. 渐进式 Freemium 支付与权益闭环**
  - 接入 Stripe / LemonSqueezy（适合全球个人/小团队 SaaS 收款与税务处理），打通 `account_entitlements` 自动升降级 Webhook 与自助账单管理。
  - 落实清晰的免费 vs 付费权益分层（见第六节）。
- **2. 小团队评审与知识复利深化**
  - 完善节点评审工作流（未读角标、未解决筛选、`@提及` 通知）与外部 Agent 提案入 Spatial Diff 审查。
  - 强化跨图综合（多图汇总生成新导图/简报）与团队模板库共享。
- **3. 按需触发基建升级**
  - 仅在指标触发阈值时开启：挂载 **Cloudflare R2** 承载大 PDF/高分辨率图片，平滑解除 4 MiB 限制；为高并发 Team 空间评估引入 **Durable Objects WebSocket** 实时同步与 Follow-Me 演示。

---

## 六、商业化与 Open-Core 边界设计

### 6.1 Open-Core 开源与私有边界（零模糊地带）

| 层级 | 归属与许可 | 包含内容 | 战略作用 |
| --- | --- | --- | --- |
| **开源生态层** | **MIT / Apache-2.0**（npm 公开分发） | `@loomind/core`（数据模型、9 大布局、14 模板、Loro 适配器、I/O 编解码、Brief/Pitch IR）<br>`@loomind/ai`（SSE 协议、Intent Router 规则、Spatial Diff 提案模型、MCP Server 核心）<br>`@loomind/editor`（React 混合画布、Outliner、Pitch 渲染器、PPTX/PDF 导出器）<br>`@loomind/mcp`（开源 MCP 客户端/CLI 桥接） | 建立行业事实标准、吸引 AI 应用开发者嵌入、赢得技术信任与 GitHub Star、向云端工作台导流 |
| **托管商业层** | **私有闭源**（`apps/web` 云端托管服务） | 多模型编排网关（GPT + Grok + Gemini 深度搜证、搜图与 Council 思辨）、私有资料证据池与服务端解析、D1/R2 托管存储与 20+ 历史/命名里程碑、跨图 FTS5 知识网络、团队工作区/权限/评论/分享密码控制、Hosted Remote MCP API 与计费权限体系 | 承担算力/检索/存储成本、交付开箱即用的“零配置终极体验”、实现高毛利 SaaS 订阅变现 |

### 6.2 渐进式 Freemium 权益矩阵（建议方案）

| 权益维度 | Free（永久免费） | Pro（个人专业版，例 $12–$15/月） | Team（小团队版，例 $19–$25/席/月） |
| --- | --- | --- | --- |
| **核心编辑与 9 种混排结构** | 完整可用（无节点数阉割） | 完整可用 | 完整可用 |
| **无水印专业导出** | SVG / PNG / PDF / `.xmind` / Markdown / OPML **永久无水印** | 全格式无水印 + 完整 Pitch v2 原生 `.pptx` 与高级文稿编译 | 同 Pro + 团队自定义主题/模板 |
| **AI 协创与联网搜证** | 每日基础轻量 AI 额度（适合构思与局部扩写）+ 限量体验深度搜证 | 高频 **Deep Research（GPT 权威主搜 + Grok 搜图/X 搜索）+ Multi-Model Council + Red Team 质检** | 更高共享池额度 + 优先模型通道 |
| **私有证据池与存储** | 基础单图/资料限额（满足日常轻量笔记） | 大容量 PDF/长文/网页证据池 + 无限命名里程碑 + 跨图知识检索与反链 | 团队共享知识库检索 + 更大空间容量 |
| **协作、分享与 MCP** | 公开只读链接、基础 1–2 人协作、只读/基础 MCP 配额 | 分享链接密码/有效期/锁定版本、高配额读写 MCP & Agent API | 完整团队工作区角色管理、团队模板库、评审通知、Follow-Me 演示与团队审计 |

---

## 七、关键成功指标（North Star Metrics & 验收门禁）

在未来 3–6 个月内，用以下 **6 组硬指标** 检验战略是否走对，避免陷入“只写代码不验证价值”的陷阱：

1. **冷启动激活率（Activation）**：访问 Landing / `/try` 的海外用户中，**进入画布并完成首次有效编辑或 AI 建图**的比例（目标：≥ 35%）；其中转化为注册用户的比例（目标：≥ 15%）。
2. **核心闭环完成率（Hero Loop Rate）**：新创建导图中，**触发了至少 2 个高价值环节**（如「搜证/资料建图 + Spatial Diff 审查」或「导图 → Pitch / PRD / 公开简报交付」）的占比。
3. **AI 意图准确度与采纳率（AI Trust）**：离线 `evals/ai-intent` 回归保持 ≥ 90% 通过率；线上 Spatial Diff 提案采纳率 ≥ 60%，AI 生成后整图立即撤销率持续下降。
4. **分享裂变系数（PLG Loop）**：通过 `/view/:id` 公开交互简报带来的新访客占比与 `Remix/Duplicate` 转化率。
5. **Open-Core 生态势能**：`@loomind/*` npm 周下载量、`@loomind/mcp` 活跃连接 Token 数、GitHub Star 与外部嵌入案例数。
6. **单位经济健康度（Unit Economics）**：单次 AI 请求平均模型+搜索成本严格受控；在引入付费墙后，Pro 付费转化率（目标：活跃用户 3%–5%）能够覆盖全站免费层算力与边缘成本并实现正向现金流。

---

## 附录：当前仓库战略相关关键文件索引

- 引擎与模型核心：[`packages/core/src/model/document.ts`](../packages/core/src/model/document.ts)、[`packages/core/src/store/loro-adapter.ts`](../packages/core/src/store/loro-adapter.ts)、[`packages/core/src/pitch/schema.ts`](../packages/core/src/pitch/schema.ts)、[`packages/core/src/io/brief-compiler.ts`](../packages/core/src/io/brief-compiler.ts)、[`packages/core/src/io/fidelity.ts`](../packages/core/src/io/fidelity.ts)
- AI 意图、审查与协议：[`packages/ai/src/intent.ts`](../packages/ai/src/intent.ts)、[`packages/ai/src/quality.ts`](../packages/ai/src/quality.ts)、[`packages/ai/src/proposals.ts`](../packages/ai/src/proposals.ts)、[`packages/ai/src/mcp/server.ts`](../packages/ai/src/mcp/server.ts)、[`evals/ai-intent/README.md`](../evals/ai-intent/README.md)
- 编辑器与空间审查：[`packages/editor/src/canvas/SpatialDiffLayer.tsx`](../packages/editor/src/canvas/SpatialDiffLayer.tsx)、[`packages/editor/src/chrome/EvidenceDrawer.tsx`](../packages/editor/src/chrome/EvidenceDrawer.tsx)、[`packages/editor/src/pitch/pptx-export.ts`](../packages/editor/src/pitch/pptx-export.ts)
- Web 端与边缘后端：[`apps/web/worker/ai-providers.ts`](../apps/web/worker/ai-providers.ts)、[`apps/web/worker/ai-search.ts`](../apps/web/worker/ai-search.ts)、[`apps/web/worker/knowledge.ts`](../apps/web/worker/knowledge.ts)、[`apps/web/worker/agent-api.ts`](../apps/web/worker/agent-api.ts)、[`apps/web/worker/plans.ts`](../apps/web/worker/plans.ts)、[`apps/web/worker/content-storage.ts`](../apps/web/worker/content-storage.ts)
- SDK 集成与发布规范：[`docs/PACKAGES.md`](PACKAGES.md)、[`packages/AGENTS.md`](../packages/AGENTS.md)、[`docs/MULTI_MODEL_SETUP.md`](MULTI_MODEL_SETUP.md)
