# Loomind Pitch 3.0：内容驱动视觉架构升级方案（2026-12-04）

基线提交：`3d221f4`（`origin/main`）  
适用范围：`packages/core`、`packages/ai`、`packages/editor`、`apps/web`

---

## 1. 核心判断与设计原则

### 1.1 为什么“只做漂亮模板”是本末倒置

当前 Pitch（[compiler.ts](../packages/editor/src/pitch/compiler.ts)、[PitchOverlay.tsx](../packages/editor/src/pitch/PitchOverlay.tsx)、[pptx-export.ts](../packages/editor/src/pitch/pptx-export.ts)）的根本问题不只是界面朴素，而是**信息密度与叙事结构天然不足**：

- **思维导图是低熵索引骨架**：节点通常只有 3–8 个字的短语，面向“发散与梳理”；
- **高质量 PPT 是高密度结构化论证**：面向“说服与决策”，必须具备**结论式标题（Action Title）、论据与数据支撑、对比/因果/进度结构、可信出处、叙事节奏与逐字演讲词**；
- 如果把只有关键词的导图直接 1:1 套上渐变光晕、毛玻璃与动画，产出只是**“精装修的毛坯房”**——第一眼好看，却无法直接拿去向老板、客户或评委汇报。

### 1.2 三条第一性设计原则

1. **内容是底数，视觉是乘数（Content-First Compilation）**  
   先完成**资产提取 → 论证展开 → 真实搜证 → 缺口诊断 → 语义块结构化**，再由每页的**语义内容块（`PitchContentBlock`）**自动决定最匹配的视觉版式与主题渲染。
2. **单一事实源与双向反哺（No Split-Brain）**  
   导图及其证据链仍是知识底座。Pitch 过程中 AI 补充的论据、搜到的权威数据引用与补全章节，不沦为一次性草稿，而是通过现有 `AiProposal` 审阅机制**一键反哺回写原导图**（写入 `note` / 子节点 / `provenance.citations`），越做 Pitch 导图越厚。
3. **一套统一 Slide IR 驱动多端一致交付**  
   Web 全屏演示、可二次编辑的 `.pptx`（`pptxgenjs`）、16:9 终稿 PDF 与只读分享链接全部消费同一份强类型 `PitchDeckIR`，彻底消除“网页很酷、导出打回原形”的割裂感。

---

## 2. 现状盘点：短板与被埋没的高价值底座

### 2.1 当前 Pitch 链路硬伤

| 环节 | 现状文件 | 具体短板 |
| --- | --- | --- |
| 数据模型 | `packages/core/src/model/schema.ts` | `PitchStorySlideConfigSchema` 仅有排序、隐藏、标题/备注覆盖、展开深层子节点 4 项，无法承载结构化论证块、图表、证据、演讲稿与缺口诊断。 |
| 编译器 | `packages/editor/src/pitch/compiler.ts` | 仅 4 种版式（`cover` / `toc-grid` / `bullet-list` / `split-media`）；丢弃了节点的 `structure`、`provenance.citations`、`callout`、`equation`、`labels`、`markers`、`href.mapTopic`；连已提取的 `taskStatus` 在渲染和导出里也未消费。 |
| 演示层 | `packages/editor/src/pitch/PitchOverlay.tsx` | 直接复用导图画布纯色 `palette.canvasBg`，无独立舞台皮肤、无缩略图总览、无证据抽屉、无演讲稿/Q&A 预演，也未接入 `aiRuntime`。 |
| 导出层 | `packages/editor/src/pitch/pptx-export.ts` | 纯色背景 + 简单矩形文本框堆砌，无主题底图、无原生图表、无局部导图矢量切片，与网页观感落差大。 |

### 2.2 可直接复用的现有底座资产（Loomind 独有优势）

Loomind 已经具备做出“有据可查、内容丰满、结构清晰”演示文稿的几乎全部底牌，关键是把它们接通到 Pitch 管线：

| 现有能力 | 代码位置 | 在 Pitch 3.0 中的价值 |
| --- | --- | --- |
| **节点证据溯源** | `packages/core/src/model/schema.ts` (`TopicProvenanceSchema`, `TopicCitationSchema`)、`packages/editor/src/chrome/EvidenceDrawer.tsx` | 把 PDF 页码、网页段落、原文 `quote`、来源 URL 直接升级为 PPT 证据块与底部来源角标。 |
| **9 种分析结构 + 无头 SVG 引擎** | `packages/core/src/layout/engine.ts`、`packages/core/src/io/svg-serializer.ts` | 可直接把鱼骨图、时间轴、矩阵、组织架构或复杂子树渲染为匹配当前 PPT 主题的高清矢量局部图。 |
| **Pro AI SSE 流式管线** | `packages/ai/src/protocol.ts`、`packages/ai/src/sse-transport.ts`、`apps/web/worker/ai.ts`、`ai-providers.ts`、`ai-lifecycle.ts` | 已有统一鉴权、每日额度原子扣减、60s 首字 / 180s 总超时控制与 Mock 回退，只需扩展新 intent。 |
| **Tavily 权威加权搜证** | `apps/web/worker/ai-search.ts` | 已内置低质站过滤、官方文档加权、`search:tavily` 独立月度配额保护，可按需为薄弱章节补真数据与真实出处。 |
| **Spatial Diff 提案审查机制** | `packages/ai/src/proposals.ts`、`packages/editor/src/canvas/SpatialDiffLayer.tsx` | Pitch 补充的新论据与引用可直接转成标准 `AiProposalItem[]`，供用户逐条采纳/拒绝写回导图。 |
| **细粒度 Loro CRDT + `pitchPlan` 字段** | `packages/core/src/store/loro-adapter.ts`、`commands.ts`、`reducer.ts` | 已有 `sheet/setPitchPlan` 命令和 `sheetMeta` 序列化链路，扩展可选字段即可向后兼容持久化。 |
| **跨图检索与双链** | `packages/core/src/model/knowledge.ts`、`MindmapTopic.href.mapTopic` | 支持按需拉取关联导图的节点摘要，打破单张导图素材上限。 |
| **导出保真契约报告** | `packages/core/src/io/fidelity.ts` | 扩展 PPTX 保真项，向用户透明说明图表、公式、引用、动态效果的保留或降级策略。 |

---

## 3. 总体架构：三层编译流水线 + 双向反哺闭环

```text
                       ┌───────────────────────────────────────────────┐
                       │          MindmapDocument (事实源)              │
                       │  rootTopic / notes / citations / tasks /      │
                       │  equations / structure / images / mapTopic    │
                       └───────────────┬───────────────▲───────────────┘
                                       │               │
                 (L1 确定性提取)        │               │ (双向反哺：生成 AiProposalItem[]
                                       ▼               │  经 Spatial Diff 审阅写入导图)
                       ┌───────────────────────────────┴───────────────┐
                       │   Layer 1: Deterministic Content Extractor    │
                       │   · 深层子树语义聚合  · 证据/公式/任务/结构提取  │
                       │   · KPI/对比启发式识别 · sourceContentHash 标脏 │
                       └───────────────────────┬───────────────────────┘
                                               │
                     (可选，按场景/章节触发)     ▼
                       ┌───────────────────────────────────────────────┐
                       │   Layer 2: AI Pitch Content Engine (SSE)      │
                       │   · Action Title 结论化改写  · 论点与细节展开    │
                       │   · 可控 Tavily 联网补真数据 · 汇报缺口诊断      │
                       │   · 逐字演讲稿 + 评委追问 Q&A 预演              │
                       └───────────────────────┬───────────────────────┘
                                               │ 输出/持久化至 sheet.pitchPlan
                                               ▼
                       ┌───────────────────────────────────────────────┐
                       │        Unified PitchDeckIR (统一中间表示)       │
                       │  deckMeta + gaps + qaPrep + slides[]          │
                       │  每页含: actionTitle + blocks[] + citations   │
                       │          + speakerScript + layoutOverride     │
                       └───────┬───────────────┬───────────────┬───────┘
                               │               │               │
            ┌──────────────────┘               │               └──────────────────┐
            ▼                                  ▼                                  ▼
┌────────────────────────┐      ┌────────────────────────────┐      ┌────────────────────────┐
│ Web 互动 Pitch 演示     │      │ 升维版 pptxgenjs 导出       │      │ 16:9 终稿 PDF /         │
│ · 10 语义版式 + 5 皮肤  │      │ · Canvas 预渲染 1080p 底图  │      │   只读分享 ?view=pitch  │
│ · 活导图局部 SVG 切片   │      │ · 原生可编辑形状/文本框      │      │ · 像素级零走样还原       │
│ · 证据抽屉/讲稿/Q&A    │      │ · slide.addChart 原生图表   │      │ · 支持密码/过期/引用展开 │
│ · G 键缩略图 + 双屏视角 │      │ · 3× PNG 局部导图/公式嵌入   │      │                        │
└────────────────────────┘      └────────────────────────────┘      └────────────────────────┘
```

### 关键架构设计点
- **零 AI 依赖也能显著变强**：Layer 1 是纯确定性前端编译器，即使未登录、无 `aiRuntime` 或在独立 `@loomind/editor` SDK 嵌入场景下，也能产出包含证据引用、任务进度、KaTeX 公式、KPI 数字识别、局部结构图与 10 种视觉版式的丰富 Deck。
- **AI 不直接生成 HTML，只生成强类型语义块**：彻底避免脆弱 HTML 排版错乱、XSS 风险以及无法导出可编辑 `.pptx` 的顽疾。
- **内容决定版式，人类保留终审权**：每页由语义块自动匹配最佳版式，但用户可随时一键切换兼容版式、手动编辑结论标题/讲稿，且在原导图变动时不会静默覆盖用户的精修内容。

---

## 4. 核心数据契约设计（`packages/core` 向后兼容升级）

为守住“历史 `.loomind.json` 与 Loro v1/v2 快照 100% 兼容”红线，**继续演进现有 `MindmapSheet.pitchPlan`，所有新增字段全部设为可选**，不引入破坏性版本迁移。

### 4.1 强类型语义内容块 `PitchContentBlock`

每页幻灯片的核心不再是 `bullets: string[]`，而是 1–2 个强类型语义块（控制在合理密度内，避免“Word 墙”）：

```ts
export type PitchGrounding = "map" | "source" | "web-search" | "estimate";

export type PitchContentBlock =
  | {
      kind: "argument-cards";
      items: Array<{
        id: string;
        headline: string;       // 观点短标题（<= 48 字）
        detail?: string;        // 论据展开说明（<= 200 字）
        subPoints?: string[];   // 最多 4 条支撑要点
        icon?: string;          // lucide 图标白名单 key
        tag?: string;           // 标签/分类（可来自 topic.labels）
        citationIds?: string[]; // 关联本页 citations
        sourceTopicId?: string;
      }>;
    }
  | {
      kind: "metrics";
      items: Array<{
        label: string;          // 指标名称
        value: string;          // 大数字主体，如 "+42%" / "3.2x" / "$1.8M"
        delta?: string;         // 同比/变化说明
        context?: string;       // 口径与业务含义
        grounding: PitchGrounding;
        citationIds?: string[];
      }>;
    }
  | {
      kind: "comparison";
      columns: Array<{
        title: string;
        badge?: string;
        emphasis?: "neutral" | "positive" | "negative" | "recommended";
        points: string[];
      }>;
      rows?: Array<{ dimension: string; values: string[] }>; // 支持对比矩阵表
      verdict?: string;         // 底部一行对比结论
    }
  | {
      kind: "timeline";
      steps: Array<{
        phase: string;          // 如 "Q1" / "Phase 1" / "2026.06"
        title: string;
        detail?: string;
        status?: "done" | "active" | "upcoming";
      }>;
    }
  | {
      kind: "chart";
      chartType: "bar" | "line" | "pie";
      title?: string;
      unit?: string;
      labels: string[];         // X 轴或分类（2..8 项）
      series: Array<{ name: string; values: number[] }>; // 1..3 组
      insight?: string;         // 图表核心洞察一句总结
      grounding: PitchGrounding;
      citationIds?: string[];
    }
  | {
      kind: "evidence-quote";
      quote: string;            // 核心金句 / 原文证据摘录
      attribution?: string;     // 来源人/报告名/页码
      takeaway?: string;        // 这条证据说明了什么
      citationIds?: string[];
    }
  | {
      kind: "task-progress";
      completed: number;
      total: number;
      items: Array<{ title: string; status: "todo" | "done"; tag?: string }>;
    }
  | {
      kind: "formula";
      latex: string;
      explanation?: string;
      steps?: string[];
    }
  | {
      kind: "diagram-slice";
      topicId: string;          // 从原导图截取该分支渲染高清矢量子图
      maxDepth?: number;        // 默认 3
      caption?: string;
    };
```

### 4.2 扩展 `PitchStorylineSchema`（`sheet.pitchPlan`）

```ts
export type PitchAudience = "executive" | "client" | "review" | "pitch" | "teaching";
export type PitchFramework = "auto" | "scqa" | "problem-solution" | "retrospective" | "custom";
export type PitchDeckThemeId =
  | "match-map"
  | "keynote-obsidian"
  | "linear-tech"
  | "swiss-editorial"
  | "mckinsey-brief"
  | "aurora-glass";

export type PitchSlideLayout =
  | "cover"
  | "toc-grid"
  | "section-divider"
  | "bento-grid"
  | "kpi-metrics"
  | "comparison"
  | "timeline"
  | "quadrant"
  | "chart-insight"
  | "evidence-spotlight"
  | "split-live-diagram"
  | "split-media"
  | "bullet-list";

export interface PitchGapItem {
  id: string;
  severity: "high" | "medium";
  title: string;              // 例：“缺少量化业务收益指标”
  reason: string;             // 为什么针对当前受众需要补充
  suggestedTopicId?: string;  // 建议挂到哪个分支，或新增主分支
  suggestedPrompt: string;    // 一键补全时发给 AI 的精准指令
  resolved?: boolean;
}

export interface PitchQaItem {
  id: string;
  question: string;           // 老板/评委最可能追问的尖锐问题
  suggestedAnswer: string;    // 结合导图与证据的建议应答
  relatedSlideId?: string;
  citationIds?: string[];
}
```

单页配置 `PitchStorySlideConfigSchema` 在原有 `id`、`topicId`、`hidden`、`customTitle`、`customNote`、`includeDeepChildren` 基础上，**向后兼容新增可选字段**：

- `kind?: "topic-backed" | "section-divider" | "synthesized"`（支持 AI 为缺口补全独立章节页，`topicId` 可选或指向挂载父节点）
- `actionTitle?: string`（结论式页面大标题，≤ 120 字）
- `keyTakeaway?: string`（底部/顶部一句话核心洞察，≤ 200 字）
- `layoutOverride?: PitchSlideLayout`（单页版式切换持久化）
- `blocks?: PitchContentBlock[]`（结构化语义内容块，≤ 2 个/页）
- `citations?: TopicCitation[]`（本页引用的来源证据，≤ 6 条/页，复用 `TopicCitationSchema`）
- `speakerScript?: string`（逐字演讲稿，≤ 2000 字）
- `sourceContentHash?: string`（编译时对应导图子树的轻量哈希，用于检测原导图更新后标脏）
- `enrichedByAi?: boolean`、`writtenBackToMap?: boolean`

### 4.3 存储体积与 Loro CRDT 安全护栏

`LoroSyncAdapter` 将 `sheet.pitchPlan` 以 JSON 字符串写入 `sheetMeta`（`packages/core/src/store/loro-adapter.ts:500`），而云端文档存在 4 MiB 安全限制，因此必须在 Zod Schema 与编译器层设定硬性配额：

- 单张画布 `slides` 上限维持 `<= 60`（AI 编译推荐 8–18 页，拒绝注水）；
- 每页 `blocks <= 2`，`citations <= 6`（每条 `quote <= 400` 字），`speakerScript <= 2000` 字；
- `qaPrep <= 8`，`gaps <= 8`；
- **图片绝不重复塞入 `pitchPlan`**：始终通过 `topic.image.resourceId` 引用 `doc.assets`，`diagram-slice` 仅存 `topicId` 按需实时渲染；
- 整份 `pitchPlan` 序列化后控制在 **≤ 120 KiB** 内，对 Loro 快照与同步带宽影响微乎其微。

---

## 5. 关键子系统落地细则（如何做）

### 5.1 Layer 1：确定性内容提取器（先榨干导图已有资产）

新增 `packages/editor/src/pitch/extractor.ts`，替代当前 `compiler.ts` 中粗暴截取 1 层 `children` 的逻辑：

1. **富语义全量采集（每个分支生成 `TopicSemanticBundle`）**
   - **证据聚合**：递归收集该分支及其子节点的所有 `provenance.citations`，按 `(sourceName, locator, url)` 去重，保留高信息量 `quote`；
   - **备注与重点标注**：提取分支与关键子节点的 `note.text`（按 Markdown 段落切分首段摘要，保留完整备注进 `speakerScript` 候选）以及 `callout`（直接升格为页内重点高亮条或 `keyTakeaway`）；
   - **任务进度统计**：若分支下含 `>= 2` 个 `task` 节点，自动聚合生成 `task-progress` 块（完成数/总数/进度条 + 清单）；
   - **数学公式与媒体**：提取 `equation.latex` 生成 `formula` 块；收集分支及直接子节点中的有效图片（不再漏掉子节点配图）；
   - **跨图资料按需引用**：若节点带有 `href.kind === "mapTopic"`，在 Pitch 顶部或导演抽屉给出“关联导图可拉取”提示（Web 端可通过现有知识接口只读拉取目标子树摘要注入，避免同步阻塞）。

2. **零成本结构化信号识别（启发式规则）**
   - **结构优先**：
     - `branch.structure === "timeline"` 或子节点以 `Q1/Q2`、`阶段一/二`、`Step 1/2`、`2025/2026` 开头 → 自动编译为 `timeline` 块；
     - `branch.structure === "matrix"` 或恰有 4 个带子要点的对称分支 → 映射为 `quadrant` 布局；
     - `branch.structure` 为 `fishbone` / `org` / `treeTable`，或子树深度 `>= 3` 且节点数 `>= 8` → 自动附加 `diagram-slice` 块（左侧提炼要点 + 右侧嵌入高清结构图）；
   - **数字指标识别**：检测子节点中含百分比、倍数、金额、增长率模式（如 `+45%`、`3.2x`、`¥120万`、`99.9%`），若命中 `>= 2` 项，自动抽取为 `metrics` 块（标注 `grounding: "map"`）；
   - **双栏对比识别**：恰有 2 个主要子节点且各带子项，或标题含“对比 / VS / 现状与目标 / 优劣 / Pros & Cons” → 自动编译为 `comparison` 块；
   - **金句/单核心观点识别**：仅有 0–1 个子节点但带有 `callout`、较长 `note` 或高质量 `citation.quote` → 自动编译为 `evidence-quote` 块。

3. **导图更新后的脏检测（Stale Detection）**
   - 为每个 `topic-backed` 页计算轻量 `sourceContentHash`（基于该分支及子节点的标题、备注、任务、引用文本的 FNV-1a 哈希）；
   - 用户改完导图再打开 Pitch 时，若某页的 `enrichedByAi` 或人工精修已保存且哈希变化，在导演大纲该页旁显示**“导图已更新”微标**，提供「同步导图变动 / 用 AI 重新富化本页 / 保持当前稿」三选一，绝不静默丢稿。

---

### 5.2 Layer 2：AI Pitch 内容编译、可控搜证与缺口诊断

这是解决“内容空洞”的核心引擎。完全复用现有 `/api/ai/stream` SSE 链路与额度体系，**不新建重型服务**。

#### 5.2.1 扩展两个专用 AI Intent

在 `packages/ai/src/protocol.ts` 和 `apps/web/worker/ai.ts`、`ai-providers.ts` 中新增：

1. **`pitch_compile`（整套 Deck 内容策划与编译）**
   - **输入**：`audience`（受众）、`framework`（叙事框架）、`enableWebSearch`（是否允许为薄弱章节联网补数据）、`serializePitchContext(doc, sheetId)`（专门面向 Pitch 的紧凑序列化器：在 32 KiB 预算内优先保留标题、副标题、标签、任务状态、结构类型、前 280 字备注、以及已有 `citations` 摘要，严格低于 `MAX_AI_BODY_BYTES = 64 KiB`）。
   - **流式输出顺序（契合现有 `ai-lifecycle.ts` 60s 首字超时约束）**：
     ```json
     {
       "plan": { "goal": "...", "approach": "...", "steps": ["..."] },
       "deckMeta": { "title": "...", "subtitle": "...", "recommendedTheme": "mckinsey-brief" },
       "gaps": [ /* 汇报缺口诊断 2..5 条 */ ],
       "slides": [ /* 逐页强类型 PitchStorySlideConfig（含 actionTitle / blocks / speakerScript / citations） */ ],
       "qaPrep": [ /* 3..5 个评委追问与参考应答 */ ],
       "summary": "..."
     }
     ```
   - **大导图防超时策略**：若根分支数 `> 12` 或估算输出超限，客户端自动分两阶段调度——第 1 步快速生成大纲骨架 + 缺口诊断 + 核心前 8 页，其余章节在后台或点击“继续富化剩余章节”时按每批 4 页调用 `pitch_enrich_slide`，确保 100% 在 180s 内完成。

2. **`pitch_enrich_slide`（单页定向深挖 / 缺口补全 / 重写）**
   - 支持 4 种高频单页动作（用户选中任意一页即可一键触发）：
     - **深化论据**：把干瘪短词展开为有逻辑支撑的 `argument-cards` + 逐字讲稿；
     - **联网补数据/案例**：显式启用 Tavily 搜证，补充带真实 URL 和来源名的 `metrics` / `chart` / `comparison`；
     - **提炼对比或图表**：将一段分散要点重构为对比矩阵或结构化图表；
     - **一键补全缺口页**：基于 `PitchGapItem.suggestedPrompt` 生成完整新页。

#### 5.2.2 真实搜证与防幻觉机制（复用 `apps/web/worker/ai-search.ts`）

- **严格配额隔离与按需触发**：
  - `ai-search.ts` 使用 `ai_usage_daily` 的 `bucket_key = 'search:tavily'` 月度 1,000 次配额（与 `sub:*` 每日 Pro AI 配额独立）；
  - 默认策略：`pitch_compile` 仅在用户显式勾选 **「联网补充行业数据与案例」** 时触发搜索，单次最多为导图中最薄弱的 **2 个分支**生成查询词（避免一次编译打爆月度配额）；`pitch_enrich_slide` 勾选搜证时单页消耗 1 次查询。
  - 若 `SearchQuotaReached` 触发，优雅降级为纯导图内容编译，并在 UI 提示“本月联网搜证额度已用尽，本次仅基于当前导图与已有材料生成”，不阻断主流程。
- **防幻觉硬约束（Prompt + Schema 双保险）**：
  - 所有 `metrics` 与 `chart` 块强制要求携带 `grounding: "map" | "source" | "web-search" | "estimate"`；
  - 若 `grounding === "web-search"` 或 `"source"`，必须绑定有效 `citationIds`（且 URL 只能来自本次 Tavily 返回结果或导图既有 `citations`，后处理校验拦截编造链接）；
  - 若缺乏真实数据，Prompt 禁止模型编造百分比或金额，只能输出定性结构（如 `comparison` / `argument-cards`）或显式标记 `grounding: "estimate"`（UI 渲染柔和的“估算示意”角标提示用户核对）。

#### 5.2.3 内容反哺导图（Write-back via Spatial Diff）

在 Pitch 顶部或单页操作栏提供 **「同步丰富内容回导图」** 按钮：
- 新增 `buildPitchWritebackProposals(doc, sheetId, slideIds)`（复用 `packages/ai/src/proposals.ts` 的 `AiProposalItem` 结构）：
  - AI 展开的论据与数据摘要 → 生成 `setNote` 或 `addChildren` 提案；
  - Tavily 搜到的真实来源 → 生成 `setProvenance` 提案（`sourceKind: "search"`）；
  - 缺口诊断补全的新章节页 → 生成在 `root` 或目标父节点下 `addChildren` 的提案。
- 切回画布时，这些提案直接通过现有 `SpatialDiffLayer`（绿/琥珀幽灵节点预览）展示，用户可逐条 Accept/Reject，采纳后进入单步 Undo 栈，并把对应 slide 的 `writtenBackToMap` 置为 `true`。

---

### 5.3 Layer 3：内容驱动的视觉排版与电影级演示体验

视觉严格服务于前两层产出的内容块，绝不喧宾夺主。

#### 5.3.1 语义块 → 版式自动路由表（`layout-router.ts`）

| 优先级 | 页面内容特征（`blocks[]`） | 默认路由版式 | 允许一键切换的兼容版式 |
| --- | --- | --- | --- |
| 1 | `kind === "section-divider"` | `section-divider`（超大编号 + 章节导语） | `cover` |
| 2 | 含 `diagram-slice` | `split-live-diagram`（左结论卡片 + 右活导图高清 SVG） | `bento-grid`, `split-media` |
| 3 | 含 `chart` | `chart-insight`（主 SVG 图表 + 右侧核心洞察与来源） | `kpi-metrics`, `bento-grid` |
| 4 | 含 `metrics`（≥ 2 项） | `kpi-metrics`（大字号渐变 KPI 指标墙 + 口径说明） | `bento-grid`, `comparison` |
| 5 | 含 `comparison` | `comparison`（双栏对比卡 / 矩阵表 + 底部结论条） | `bento-grid`, `bullet-list` |
| 6 | 含 `timeline` | `timeline`（横向节点连线 + 里程碑状态胶囊） | `bento-grid`, `bullet-list` |
| 7 | 含 `evidence-quote` 或 `formula` | `evidence-spotlight`（居中大字金句 / KaTeX 公式 + 底部出处） | `split-media` |
| 8 | 含 `argument-cards` 且为 4 项矩阵特征 | `quadrant`（咨询级 2×2 四象限） | `bento-grid`, `bullet-list` |
| 9 | 含 `argument-cards`（3–6 项）或 `task-progress` | `bento-grid`（苹果风不对称网格卡 + 图标 + 进度条） | `bullet-list`, `quadrant` |
| 10 | 有 `imageDataUrl` 或独立长备注 | `split-media`（左要点 + 右等比大图/注释卡） | `bullet-list` |
| 11 | 其他兜底 | `bullet-list`（升级排版：序号徽章 + 副说明 + 进度状态） | `bento-grid` |

> **关键细节**：所有版式在底部统一保留 **1 行「结论/来源底栏」**——有 `citations` 时渲染紧凑的可点击来源角标（如 `[1] Gartner 2026 p.14`），点击直接呼出复用后的 `EvidenceDrawer` 查看原文片段与外部链接。

#### 5.3.2 5 套独立 Deck 视觉皮肤（`themes.ts`）

解耦导图 `PALETTES` 与演示皮肤（保留 `match-map` 选项兼容旧习惯），每套皮肤定义背景氛围层、排版字阶、卡片材质、强调色与图表色板：

| Theme ID | 风格定位 | 视觉设计要点 | 适用场景 |
| --- | --- | --- | --- |
| `mckinsey-brief` | **咨询战略（默认推荐）** | 极净白底 + 顶部 Action Title 结论栏 + 深海军蓝/克莱因蓝强对比 + 底部规范来源脚注线 | 老板汇报、评审、商业分析 |
| `keynote-obsidian` | **极夜玻璃** | 深邃黑底 `#090B11` + 双径向 Mesh 柔光 + 1px 半透明玻璃 Bento 卡 + 高亮强调渐变字 | 产品发布、融资路演 |
| `linear-tech` | **极客网格** | 炭黑底 + 细微点阵网格背景 + 等宽字体眉标（Eyebrow）+ 霓虹微光关键数字 | 技术架构评审、开发者分享 |
| `swiss-editorial` | **瑞士画册** | 暖纸米白 `#F8F5EE` + 强对比大字号标题 + 极细黑线网格分割 + 国际橙点缀 + 超大页码 | 学术研究、深度读书/内容分享 |
| `aurora-glass` | **极光轻透** | 浅冷灰白底 + 柔和极光渐变角晕 + 纯白浮雕阴影卡片 | 团队周会、教学培训、复盘 |

#### 5.3.3 演示交互体验升级

- **顶部「汇报策划条」**：一键选择受众/框架/主题、触发 AI 内容编译（带联网搜证开关）、查看缺口诊断气泡（如“发现 3 处汇报缺口”）；
- **单页悬浮微调条**：一键换版式（仅显示当前内容块兼容的版式）、单页 AI 深挖/联网补数据、手动内联微调 `actionTitle` 与 `keyTakeaway`；
- **演说者辅助升级**：原 Notes 抽屉升级为双 Tab——**「逐字演讲稿」** + **「Q&A 预演」**；按 `G` 键呼出 **全览缩略图网格**（支持拖拽调序）；按 `P` 键通过浏览器原生 `BroadcastChannel` 打开**双屏演讲者视图**（主屏投影纯净画面，本机窗口看当前页、下一页预览、逐字稿、Q&A 与计时器）；
- **活导图局部渲染（`diagram-slice.ts`）**：构造仅含 `branch` 子树（截断至 `maxDepth`）的临时 `MindmapDocument`，套用当前 Deck Theme 的临时色板，调用现有 `LayoutEngine` + `serializeToSvg({ transparentBg: true })` 生成矢量 SVG，并按 `sourceTopicId` + `themeId` + `sourceContentHash` 做内存 LRU 缓存，保证翻页丝滑无卡顿。

---

### 5.4 多通道高保真交付（解决“网页好看、导出变丑”）

#### 5.4.1 `pptxgenjs` 视觉升维方案（升级 `packages/editor/src/pitch/pptx-export.ts`）

继续坚持 `pptxgenjs` 纯前端生成可编辑 `.pptx`（零服务端成本、符合 `@loomind/editor` SDK 契约），通过 **“底图栅格化 + 前景原生化”** 把导出颜值拉升到与 Web 预览 85%–90% 一致：

1. **离屏 Canvas 预渲染 1920×1080 主题底图（`pptx-bg-canvas.ts`）**  
   针对当前 Deck Theme，在导出开始前一次性用 HTML5 Canvas 绘制 1920×1080 背景（含径向光晕、点阵/网格纹理、章节装饰光带，区分 Cover / Section / Content 3 张母版底图），转为 PNG DataURL 赋给 `slide.background = { data }`。这是跨 PowerPoint / WPS / Keynote 呈现高级质感且 100% 不走样的最佳工程解。
2. **10 种语义版式原生对象绘制**
   - `bento-grid` / `quadrant` / `comparison` / `timeline` / `kpi-metrics`：全部按 16:9（`10" × 5.625"`）精密栅格坐标系，用原生 `roundRect`、`line`、圆角标签与自适应字号文本框绘制，**每一个字和每一张卡片在 PowerPoint 里都可双击编辑**；
   - `chart` 块：直接调用 **`slide.addChart(pptx.ChartType.bar | line | pie, ...)`** 生成**原生可编辑数据图表**（嵌入真实 Excel 数据表，在 PowerPoint 中可改数实时联动）；
   - `diagram-slice` 与 `formula`：复用 `export-raster.ts` 的离屏 SVG → Canvas 链路栅格化为 **3× 高清透明 PNG** 等比嵌入；
   - `citations` 与 `speakerScript`：每页底部绘制规范来源脚注行（小号 muted 文本），逐字演讲稿与关联 Q&A 写入原生 `slide.addNotes(...)`。
3. **中文排版防溢出兜底**：沿用并精细化字符宽/行高估算，大文本框统一启用 `fit: "shrink"` + `valign: "top"`，保证中英混排在 WPS/Keynote/Office 均不越界。

#### 5.4.2 16:9 终稿 PDF 与在线只读 Pitch 分享

- **16:9 高保真演示 PDF**：适合追求毛玻璃、渐变字、自定义字体 100% 像素零走样的终稿分发（复用现有 `jspdf` 依赖）；
- **在线互动 Pitch 分享（Gamma 模式）**：复用 `apps/web/src/ReadOnlyMap.tsx` 与现有密码/过期时间分享链路，支持 URL 参数 `?view=pitch`——打开只读分享页时直接启动全屏 Pitch 视图，观众可浏览动画、点击底部来源角标展开 `EvidenceDrawer`，也可随时切回完整导图查看全局。
- **更新 `getExportFidelityReport`（`packages/core/src/io/fidelity.ts`）**：补齐 `format === "pptx"` 的详细保真报告（标注原生可编辑图表、来源脚注、演讲备注为 `full`；局部导图与公式为栅格化 `degraded`；网页微动效与毛玻璃降级为静态底图）。

---

## 6. 基于现有架构的精确改造清单

### 6.1 `packages/core`（headless 模型、同步与序列化）

| 文件 | 改动内容 |
| --- | --- |
| `packages/core/src/model/document.ts` | 新增 `PitchContentBlock`、`PitchAudience`、`PitchFramework`、`PitchDeckThemeId`、`PitchSlideLayout`、`PitchGapItem`、`PitchQaItem` 类型；向后兼容扩展 `PitchStorySlideConfig` 与 `PitchStoryline`。 |
| `packages/core/src/model/schema.ts` | 扩展 `PitchStorySlideConfigSchema` 与 `PitchStorylineSchema`，增加所有新可选字段及体积/条数护栏校验。 |
| `packages/core/src/store/commands.ts` & `reducer.ts` | 沿用 `sheet/setPitchPlan`；确保 `pitchPlan` 仅在完全为空（无 slides 且无 deckMeta）时清理，避免丢失主题/受众设置。 |
| `packages/core/src/store/loro-adapter.ts` | 复用现有 `sheetMeta` `${prefix}:pitchPlan` JSON 读写，新增单测验证扩展字段在 Loro snapshot 往返与多端同步下零丢失。 |
| `packages/core/src/io/fidelity.ts` | 补充 `format === "pptx"` 对图表、引用脚注、演讲稿、公式、局部导图切片的保真报告条目。 |

### 6.2 `packages/ai`（强类型 AI 协议、Schema 与反哺提案）

| 文件 | 改动内容 |
| --- | --- |
| `packages/ai/src/protocol.ts` | `AiIntent` 新增 `"pitch_compile"` 与 `"pitch_enrich_slide"`；`AiStreamRequest` 新增可选 `pitchOptions?: { audience; framework; enableWebSearch; targetSlideId?; action?; focusTopicId? }`；新增紧凑上下文序列化器 `serializePitchContext()`（含 notes/citations/tasks/structure 摘要，受控在 32 KiB 内）。 |
| `packages/ai/src/schema.ts` | 新增 `AiPitchDeckStreamSchema` 与 `AiPitchSlideEnrichSchema`（严格校验 `PitchContentBlock`、`grounding`、`citations`、防造假 URL 过滤）。 |
| `packages/ai/src/actions.ts` | 新增 `runPitchCompileAction()` 与 `runPitchEnrichSlideAction()`（支持流式进度回调 `onStep`/`onSlide`、大导图分批调度与本地 Demo 回退）。 |
| `packages/ai/src/proposals.ts` | 新增 `buildPitchWritebackProposals()`，将 Pitch 新增论据、搜证引用与缺口章节转化为标准 `AiProposalItem[]`，直连现有画布 Spatial Diff 审查流。 |

### 6.3 `apps/web`（Cloudflare Worker AI 路由、受控搜证与分享视图）

| 文件 | 改动内容 |
| --- | --- |
| `apps/web/worker/ai.ts` | `VALID_INTENTS` 加入 `"pitch_compile"` 与 `"pitch_enrich_slide"`；在 `parseStreamBody` 解析并校验 `pitchOptions`（保持 `MAX_AI_BODY_BYTES = 64 KiB` 红线）。 |
| `apps/web/worker/ai-providers.ts` | 为 `pitch_compile` / `pitch_enrich_slide` 编写专用 System Prompt（强制结论式标题、语义块结构、证据绑定、禁编数据、`plan -> gaps -> slides -> qaPrep` 流式字段顺序）与 Mock 流式实现（供 E2E 与本地开发）。 |
| `apps/web/worker/ai-search.ts` | 对 `pitch_compile` / `pitch_enrich_slide` 仅在 `pitchOptions.enableWebSearch === true` 时触发 Tavily 搜证，并限制单次请求最多 2 次查询；严格继续走 `bucket_key = 'search:tavily'` 月度配额扣减与配额耗尽优雅降级。 |
| `apps/web/src/ReadOnlyMap.tsx` & `ShareDialog.tsx` | 支持 `?view=pitch` 分享参数与分享弹窗“直接以演示模式打开”勾选开关（透传给 `MindmapEditor` 的 `initialPitchMode?: boolean`）。 |

### 6.4 `packages/editor`（Pitch 引擎模块化拆解）

将原本 3 个文件重构为清晰的 `packages/editor/src/pitch/` 子模块（所有外部公开导出保持向后兼容）：

| 文件 | 职责 |
| --- | --- |
| `packages/editor/src/pitch/ir.ts` | 运行时 `PitchDeckIR`、`PitchRenderedSlide` 定义与兼容旧 `PitchSlide` 适配层。 |
| `packages/editor/src/pitch/extractor.ts` | Layer 1 确定性内容提取器（富语义收集、KPI/对比/时间轴/任务/公式识别、`sourceContentHash` 计算）。 |
| `packages/editor/src/pitch/layout-router.ts` | 语义块 → 10 种版式自动路由与兼容版式列表计算。 |
| `packages/editor/src/pitch/themes.ts` | 5 套电影级 Deck Theme（含颜色、字阶、卡片样式与 Canvas 底图绘制参数）。 |
| `packages/editor/src/pitch/diagram-slice.ts` | 基于 `LayoutEngine` + `serializeToSvg` 的分支高清局部图生成与 LRU 缓存。 |
| `packages/editor/src/pitch/compiler.ts` | 合并 Layer 1 提取结果与持久化 `sheet.pitchPlan`（AI 富化 + 用户精修 + 脏状态标记），输出统一 `PitchDeckIR`。 |
| `packages/editor/src/pitch/SlideRenderer.tsx` | 10 种语义版式组件（含轻量化 SVG 图表渲染、KaTeX 公式、证据角标与 stagger 动效）。 |
| `packages/editor/src/pitch/PitchOverlay.tsx` | 集成汇报策划条、缺口诊断条、单页微调/AI 富化、逐字稿 + Q&A 抽屉、`EvidenceDrawer`、`G` 键缩略图网格、反哺导图入口与双屏广播。 |
| `packages/editor/src/pitch/pptx-bg-canvas.ts` | 离屏 Canvas 1920×1080 主题底图生成器（Cover / Section / Content 三母版）。 |
| `packages/editor/src/pitch/pptx-export.ts` | 全新版式原生 PPTX 映射、`slide.addChart()` 原生图表、3× PNG 局部图/公式嵌入与脚注/讲稿写入。 |
| `packages/editor/src/MindmapEditor.tsx` | 增加可选 `initialPitchMode?: boolean`；向 `PitchOverlay` 透传 `aiRuntime`、`readOnly` 与反哺提案注入回调。 |

---

## 7. 分阶段实施路线图与验收标准

按“**先内容底座、再 AI 富化、再视觉版式、最后多端交付**”拆成 4 个独立可合并的 PR，每步都可独立验证、随时上线，不堆大爆炸分支：

| 阶段 | 建议分支 | 核心交付 | 必须通过的验收标准 |
| --- | --- | --- | --- |
| **PR-1（Phase 1A）：内容提取底座 & Schema 升级** | `feat/pitch-ir-and-extractor` | `core` 扩展 `PitchStorylineSchema`（全部可选字段）；`editor` 实现 `extractor.ts` + `sourceContentHash` 标脏；把导图既有的 `citations`、`note`、`callout`、`task`、`equation`、`timeline`/`matrix` 全部编译进 `PitchDeckIR`。 | ① 旧版 `.loomind.json` 与 Loro 快照 100% 兼容读写；② `pitch-compiler.test.ts` 覆盖 0–20 分支、引用去重、KPI/对比/任务/公式识别与脏哈希；③ 现有全部单测零回归。 |
| **PR-2（Phase 1B）：AI Pitch 内容编译器 + 可控搜证 + 反哺导图** | `feat/pitch-ai-content-engine` | `packages/ai` & `apps/web/worker` 新增 `pitch_compile` / `pitch_enrich_slide`；接入受控 Tavily 搜证（默认关/最多 2 次查询/配额降级）；上线汇报策划条、缺口诊断与一键补全、逐字讲稿 + Q&A 预演；支持经 Spatial Diff 反哺导图。 | ① Mock 与真实 SSE 流均可正常流式输出且遵守 64 KiB 请求与 60s/180s 超时红线；② 未授权/编造 URL 被 Schema 后处理剔除；③ 搜证配额独立记在 `search:tavily` 且耗尽时优雅降级；④ 反哺提案可逐条 Accept/Reject 并单步 Undo。 |
| **PR-3（Phase 2A）：内容驱动的 10 版式 + 5 套电影级主题 + 活导图切片** | `feat/pitch-visual-layouts-and-themes` | `layout-router.ts` + `themes.ts` + `SlideRenderer.tsx` + `diagram-slice.ts`；支持单页一键换兼容版式、底部点击角标展开 `EvidenceDrawer`、`G` 键缩略图网格拖拽排序、`BroadcastChannel` 双屏演讲者视图。 | ① 10 种版式与 5 套皮肤在明/暗宿主页及窄屏下无溢出截断；② 鱼骨图/组织架构/深层子树可渲染匹配主题的透明矢量局部图且翻页有缓存不卡顿；③ 无 `aiRuntime` 的独立 SDK 场景全部功能正常降级运行。 |
| **PR-4（Phase 2B）：`pptxgenjs` 视觉升维 + 原生图表 + 在线 Pitch 分享** | `feat/pitch-pptx-upgrade-and-share` | `pptx-bg-canvas.ts` + 重写 `pptx-export.ts`（1080p Canvas 底图 + 10 版式原生对象 + `addChart` 原生图表 + 3× PNG 局部图/公式 + 脚注与演讲稿）；补全 `fidelity.ts` PPTX 保真项；`ReadOnlyMap` 支持 `?view=pitch` 分享模式。 | ① 导出的 `.pptx` 在 PowerPoint/WPS/Keynote 中可正常打开，文字/卡片/图表均原生可编辑且长中文无溢出；② `pnpm run test:packages` 在独立消费者包和 Chromium 中全绿；③ 只读密码保护分享页可直达 Pitch 模式并查看证据抽屉。 |

---

## 8. 风险防控与生产红线清单

| 风险点 | 潜在后果 | 架构级规避措施 |
| --- | --- | --- |
| **LLM 编造数据或假链接** | 破坏 Loomind“可信、有据可查”的核心定位 | 强制 `grounding` 枚举；`web-search`/`source` 引用的 URL 必须在本次上下文或 Tavily 返回白名单内，否则自动降级为 `estimate` 并剥离伪链接。 |
| **Tavily 月度配额（1,000 次）被单用户刷爆** | 影响全站 AI 联网能力 | 搜证默认关闭需手动勾选；`pitch_compile` 硬限制最多 2 次查询；配额继续严格按 `bucket_key='search:tavily'` 原子扣减，耗尽自动降级不报错。 |
| **长导图一次编译触发 Worker 超时（180s）或输出超限** | 流中断、用户体验差 | 请求上下文严格截断在 32 KiB 内；Prompt 规定 `plan -> gaps -> slides -> qaPrep` 顺序确保首字秒出；超过 12 分支自动切换“核心先出 + 按批续写”。 |
| **Loro `sheetMeta` 体积膨胀** | 逼近 4 MiB 文档限制、同步变慢 | Zod 强制页数/字数/引用上限，整份 `pitchPlan` 控在 ≤ 120 KiB；图片与局部结构图均按引用实时渲染，绝不内联 Base64 到 `pitchPlan`。 |
| **导图修改后覆盖用户手工精修的 PPT** | 导致用户不敢在 Pitch 里改文案 | 引入 `sourceContentHash` 标脏提示而非静默重建，始终把覆盖权留给用户。 |
| **破坏生产部署或 SDK 打包契约** | `deploy-production.yml` 或 `test:packages` 失败 | 不新增 Cloudflare R2 / DO 绑定；不引入 Node-only 依赖到 `@loomind/core` / `@loomind/editor`；所有新增 Canvas/PPTX 导出逻辑保持纯浏览器兼容并沿用动态 `import("pptxgenjs")`。 |

---

## 9. 战略定力（明确不做）

- **不做自由像素拖拽的 PowerPoint 克隆体**（不加自由拖动文本框、贝塞尔图形绘制、时间轴帧动画编辑器）——用强约束的声明式语义块与一键换版式换取“3 分钟出高水准可汇报成果”的效率优势；
- **不维护二进制 `.pptx` 外部母版模板库**——避免 OOXML 兼容性泥潭和 SDK 体积膨胀，坚持“Canvas 质感底图 + 原生可编辑 `pptxgenjs`”的单一 IR 架构；
- **不为单纯炫技牺牲真实性**——没有真实数据时宁可输出扎实的逻辑对比与缺口提示，也绝不靠 AI 编造假数字凑图表。
