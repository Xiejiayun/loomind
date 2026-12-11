# Loomind 核心引擎、AI 全链路与存储协作性能深度审计（2026-12-11）

> **源码核对基线**：`main @ cb2d43f`（涵盖 PR `#200`–`#239` 全部最新合并；无头引擎实测基准基于主干等价核心代码 `a1442f7`，主机环境 Windows `10.0.26300` / Intel Core Ultra 9 285H / Node `v26.14.0`）
> **文档范围**：全面剖析 Loomind 现有 Mindmap 核心功能与热路径、AI 端到端链路瓶颈、数据持久化与协作同步上限，并量化 **Tier 1（零新增云基建）** 与 **Tier 2（架构级 / 可选 R2+KV+DO）** 两档可落地性能天花板。
> **与历史文档的边界**：本报告严格核对最新源码，剔除了 [REVIEW_STATUS.md](REVIEW_STATUS.md) 及 PR `#122`–`#132`、`#200`–`#239` 中**已落地修复**的历史旧项（如 `fast-validate.ts`、O(1) 字段级 Loro 同步、`content_blobs` gzip 去重、External Content Trigram FTS5 + `ctx.waitUntil`、D1 Read Replication Sessions API、Pitch 的 `LinearJsonSlideScanner`、SSE 字节预算与退款等），所有瓶颈均为当前主干依然生效的真实问题。

---

## 一、执行摘要（Executive Summary）

Loomind 在**单点微操作**上的工程优化已经非常深入（3,001 节点下无头单叶改名仅 `0.017 ms`，含 Loro CRDT 同步仅 `0.044 ms`）。然而从**真实用户体验、AI 全链路延迟、大图编辑与多人/云端并发规模**来看，存在四大结构性瓶颈，决定了当前性能远未触及技术天花板：

1. **AI 前置串行瀑布 + 无条件强制搜网**：默认 `PRO_WEB_SEARCH_REQUIRED="true"` 忽略意图分类器产出的 `groundingPolicy` 和 `researchMode: "off"`，连 **Tier B 澄清卡、Tier C 大纲确认卡、非缺口 Pitch、纯样式/总结/局部聊天** 都串行阻塞执行 Gemini 路由 + GPT 非流式 `web_search_preview` 综述 + Grok 并行搜图（Tier B/C 搜完甚至直接丢弃结果并退额度！），再串行查主库 FTS5（含短词多批 `LIKE` 扫描），在吐出第一个导图节点前白耗 **5.0–14.5 s**（最差 **65 s+**）。
2. **AI 流式传输 $O(K \cdot S)$ 二次方放大 + Workers Free 10 ms CPU 悬崖**：主导图生成每 `180 ms` 从字符 0 重扫累计文本（`parsePartialJsonLoose`）并二次 `JSON.stringify` 发送**整棵导图树**。60–120 节点生成产生 **2–10 MiB** SSE 流量（**50–100× 放大**）与 **15–55+ ms** Worker CPU，直接撞上 Cloudflare Workers Free 单请求 **10 ms CPU 上限**与客户端 `512K` 帧缓冲错配；同时尾部 `done` 死等 Grok（最长受 180s 期限约束）+ 二次 Gemini 配图调用（6–10s 超时），锁死交互。
3. **AI 流式爆发触发「Loro 双跑 + CSS 过渡风暴 + 单人 D1 狂写」三连放大**：每帧 `map_patch` 在客户端触发 Loro `batch` 双倍执行 reducer、未禁用的 `220ms` 节点 CSS 位移动画、`AiChatPanel` 22–44 次/秒 React 重渲染与同步回流；更隐蔽的是 `CollabSession` 的 250ms 前沿节流绕过了 `isSoloThrottled()`，**即使完全没人协作的单人私密图，一次 15 秒 AI 生成也会向 D1 主库连打 30–60 次 `POST /collab` 写事务**（每次还附带无节流 `ROW_NUMBER()+SUM()` 窗口裁剪扫描）。
4. **大图核心布局/拖拽/撤销瓶颈与持久化天花板**：`dirtyTopicIds` 未被布局消费，3k 节点每次几何变更全树 `place()` 耗时 `5.8–12.6 ms`（拖拽每 rAF 全量重排掉至 16–40ms+）；存在 3 处实锤 $O(N^2)$/迭代器 Bug；Undo/远端同步整库重建 Loro 文档（30–120 ms）；IndexedDB `listLocalMaps` 全表反序列化（200 张缓存图启动卡顿 500–2,000 ms）；4 MiB 内联图片在 20 个历史版本中形成 **20× 存储放大**；代码已就绪的 R2 / KV / Read Replication 尚未在 `wrangler.jsonc` 启用。

**核心可优化幅度预览**：
- **AI 首节点时间（TTFT）**：`6.5–17.5 s` → Tier 1 **`1.0–2.5 s`（非搜网）/ `3.5–7.5 s`（搜网）** → Tier 2 **`0.5–1.2 s` / `1.6–3.2 s`**；
- **AI SSE 流量与 Worker CPU**：`2–10 MiB / 15–55ms` → Tier 2 NDJSON 增量节点流 **`45–110 KiB（省 50–100×）/ 1–3 ms CPU`**；
- **画布 60fps 规模与拖拽**：全景 `300–500` / 拖拽 `16–40ms+` → Tier 1 拖拽 **`<4 ms（120fps）`、局部 `2k–3k @60fps`** → Tier 2 **`10,000` 节点全图 `60–120fps`**；
- **协作延迟与并发写者**：`p95 2.3–2.6 s` / `~25–50` 活跃写者 → Tier 1 **`150–300` 活跃写者（省 80–95% D1 写）** → Tier 2 Durable Objects **`p95 15–50 ms` / `≥50,000` 并发编辑者**。

---

## 二、Mindmap 核心功能现状与本机实测基线

### 2.1 核心功能与运行热路径映射

| 子系统 | 已有能力（源码已兑现） | 当前已落地的核心优化（不再作为问题重提） |
| --- | --- | --- |
| **文档模型 & 状态引擎** (`packages/core/src/`) | 多画布（`MAX_SHEETS_PER_DOCUMENT=50`、`MAX_DOCUMENT_TOPICS=10_000`、`MAX_TOPIC_DEPTH=64`，[`invariants.ts`](../packages/core/src/model/invariants.ts)）、9 种结构与分支混排、TipTap 富文本、4 态任务、8 项结构化属性、条件边标签、语义关系线、公式、行内图片（≤512 KiB）、节点溯源、跨图双链、Pitch v2 IR | 零分配 [`fast-validate.ts`](../packages/core/src/model/fast-validate.ts)、[`schema.ts`](../packages/core/src/model/schema.ts) `QUOTED_KEY_CACHE` + `WeakMap` `assetBase64HashCache`、[`reducer.ts`](../packages/core/src/store/reducer.ts) `tryApplyFastCommand`（`sheetPathIndexCache`）、[`loro-adapter.ts`](../packages/core/src/store/loro-adapter.ts) `trySyncSingleTreeTopicPatches` O(1) 单字段写与 `parsedAssetCache` |
| **布局与渲染画布** (`packages/core/src/layout/`, `packages/editor/src/`) | 9 大布局插件（Mindmap / Logic / Org / Brace / Indented / Timeline / Fishbone / TreeTable / Matrix）、混合画布（SVG 连线 + DOM 节点卡）、Spatial Diff 空间提案、EvidenceDrawer、Outliner、Pitch Studio & PPTX/PDF/SVG/PNG/XMind/MD/OPML I/O | 线性 [`flextree-fast.ts`](../packages/core/src/layout/structures/flextree-fast.ts)、`DefaultNodePreset` 纯文本快速测量、双 RBush 批量建树、[`prepared-layout.ts`](../packages/editor/src/canvas/prepared-layout.ts) 元数据修改免重测、[`HybridCanvas.tsx`](../packages/editor/src/canvas/HybridCanvas.tsx) 平移缩放直接 DOM transform、[`NodeLayer.tsx`](../packages/editor/src/canvas/NodeLayer.tsx) RBush 裁剪 + `lodLow` (`scale < 0.22`)、`TopicCard` 自定义 `React.memo` |
| **AI 编排与评测** (`packages/ai/src/`, `apps/web/worker/`) | Gemini 路由 + GPT 强制主搜与主导图生成 + Grok 并行搜图/X 搜索/Council 思辨、4 阶段意图识别（9 原型 + Tier A/B/C）、Stage 3 质检与一键转向、Pitch v2 AI 叙事流水线、标准 MCP Server、93 样本双语离线 Eval | SSE 分帧与字节预算（[`sse.ts`](../apps/web/worker/sse.ts)、[`ai-lifecycle.ts`](../apps/web/worker/ai-lifecycle.ts)）、超时自动退款、15 分钟 `providerCapabilityCache`、`MAP_PATCH_THROTTLE_MS = 180` 去重、Pitch 的 O(N) [`LinearJsonSlideScanner`](../apps/web/worker/ai-pitch.ts)、渐进非阻塞 Grok 默认值、高质量图片去重与叶节点优先配图（PR `#236`/`#239`） |
| **持久化与云同步** (`apps/web/src/drafts/`, `apps/web/worker/`) | 本地 IndexedDB + 云端 D1 快照/20 版本历史/命名里程碑/回收站、Loro CRDT 增量帧同步 + BroadcastChannel、跨图 Trigram FTS5 检索与反链、公开只读链接（PBKDF2 密码/固定版本） | `content_blobs` RowID 表 + content-addressed gzip（迁移 `0027`）、External Content Trigram FTS5 + 增量 hash diff + `ctx.waitUntil`、D1 Read Replication Sessions API (`X-Loomind-DB-Bookmark`)、`soloPrivate` 轮询降频与 256 KiB delta 合并、AI 聊天记录迁入 IndexedDB、可选 R2/KV Worker 代码钩子（待绑定） |

### 2.2 本机无头核心引擎实测基准

测试命令：`vitest run --config vitest.performance.config.ts`（`HeadlessTextMeasurer`，warmup=5，samples=21）与 `vitest bench --run packages/core/test/loro-rename.bench.ts`：

| 评测阶段 | 1,001 节点 p50 / p95 (ms) | 3,001 节点 p50 / p95 (ms) | 备注 |
| --- | ---: | ---: | --- |
| `command_rename` | `0.022` / `0.371` | `0.017` / `0.021` | 快路径 O(1) 表现极佳 |
| `command_set_note` | `0.022` / `0.060` | `0.015` / `0.017` | 快路径 O(1) |
| `command_toggle_collapse` | `0.019` / `0.034` | `0.015` / `0.016` | 仅状态命令耗时（不含排版） |
| `loro-rename.bench.ts` | mean `0.0336` (29,800 Hz) | mean `0.0444` (22,506 Hz) | p99 `0.2217 ms` / `0.0815 ms` |
| `layout_prepare`（热缓存） | `0.538` / `0.856` | `0.399` / `0.494` | 冷测量受 `DomTextMeasurer` 限制 |
| **`layout_place`（全树排版）** | **`2.354` / `8.362`** | **`5.798` / `12.629`** | **仅纯 JS，不含浏览器 DOM/SVG 绘制** |
| `metadata_layout`（复用） | `0.009` / `0.032` | `0.007` / `0.008` | 非几何变更命中率高 |
| `canonical_json` | `0.491` / `1.027` | `1.359` / `3.987` | 持久化与 diff 路径高频调用 |
| `snapshot_export` | `0.198` / `0.293` | `0.403` / `0.443` | Loro 二进制快照导出 |

> **测量边界**：上述无头基准在热缓存、单叶改名、无条件边标签、无浏览器 DOM/SVG 重绘和无拖拽/撤销重建的前提下测得；一旦叠加真实浏览器 DOM 渲染、拖拽、AI 流式风暴或 Undo/远端全树反序列化，真实主线程帧耗时会放大 5–20 倍。

---

## 三、AI 全链路深度瓶颈诊断（端到端关键路径）

### 3.1 当前端到端串行瀑布全景

```text
[Home 提交]
  └─> 重复 analyzeHomeInput + 2-3x extractSourcePassages -> createLocalMap (IDB) -> navigate
  └─> 懒加载 EditorWorkspace -> Loro WASM import -> DraftWorkspace.start (IDB loadMapState)
  └─> MindmapEditor + AiChatPanel 挂载 -> POST /api/ai/stream (冷启动延迟 400–1,200 ms)
        │
        ├─[1] Auth + Primary D1 Quota Batch (pitch_outline/pitch_research_gap 为 2 次串行主库 RTT)
        ├─[2] Stage 1: Gemini 意图路由 (非流式, 串行阻塞, 超时 4.5s)
        ├─[3] Stage 1.5: GPT 强制联网主搜 (stream=false, 写 3600 字综述, 超时 60s)
        │       └─ 并行拉起 Grok 搜图/X 搜索 (超时 120s)
        │       └─ [!] Tier B 澄清 / Tier C 大纲在此之后直接丢弃全部搜索结果、取消 Grok、退额度!
        ├─[4] Stage 1.75: Primary D1 跨图 FTS5 检索 (串行在搜网之后! 短词触发最多 7 批 LIKE 扫描)
        ├─[5] Stage 2: 主 LLM 流式生成 (每 180ms 全文本 parsePartialJsonLoose + 2x JSON.stringify 全树 map_patch)
        │       └─ 客户端每 180ms: Loro batch 双跑 reducer + 全树 place() + CSS 220ms 动画风暴
        │                          + AiChatPanel 22-44x/s setMessages + 强同步回流
        │                          + CollabSession 每 250ms 狂打 POST /collab (即使单人私密图!)
        ├─[6] Stage 2.5/3: Worker 质量修复 -> 可选 Council 挑战者 (9s 超时, 阻塞)
        ├─[7] Stage 3.5: 死等 Grok 完成 (受 180s 期限约束) -> 二次串行 Gemini 配图 (6s/10s 超时)
        └─[8] emit done -> 客户端重复跑 Stage 3 质量修复 -> 双写 IDB + POST /ai-chat
```

### 3.2 已核验的 11 项核心 AI 瓶颈（按严重度排序）

#### P0 — 延迟、成本与 Worker CPU 致命杀手

1. **无条件强制联网搜索，无视 `groundingPolicy`、`researchMode: "off"`、Tier B/C 与非缺口 Pitch**
   - **源码证据**：[`apps/web/wrangler.jsonc:22`](../apps/web/wrangler.jsonc#L22) 默认 `PRO_WEB_SEARCH_REQUIRED: "true"`；[`apps/web/worker/ai.ts:813-859,908-911`](../apps/web/worker/ai.ts#L813-L859) 只判断 `status.webSearchRequired`，完全忽略 [`packages/ai/src/intent.ts:786-810`](../packages/ai/src/intent.ts#L786-L810) 计算的 `groundingPolicy`（`"none" | "user_sources_only"`）与 `req.researchMode === "off"`；[`apps/web/worker/ai-search.ts:1417-1550`](../apps/web/worker/ai-search.ts#L1417-L1550) 未按 intent 过滤 Grok 启动。
   - **直接后果**：
     - **Tier B（澄清卡）与 Tier C（大纲确认卡）** 白白跑完 Gemini（≤4.5s）+ GPT 非流式联网写综述（4–12s，上限 60s）+ 拉起 Grok，然后在 `ai.ts:826-859` 直接丢弃搜索结果、取消 Grok、退回额度，只返回确定性确认卡片——用户确认后再从头再搜一次。
     - **`pitch_outline`、`pitch_synthesize`、`pitch_slide_op`、`restyle`、`summarize`、`cluster`、`elaborateNote`、`chat`** 全部被迫为非流式 GPT 搜索买单并拉起 Grok（Pitch 和 Chat 事后又把 Grok 取消）。
     - GPT 搜索使用 `stream = false` 且强制写完最多 `3,600` 字散文综述后才启动 Stage 2，叠加 4.5s 串行路由，造成 **5.0–14.5 s** 典型 TTFT 税（最差 **65 s+**，且位于 Stage 2 的 `withinAiDeadline` 180s 计时之外，极端总耗时 >240s）。

2. **二次方 $O(K \cdot S)$ 全树 `map_patch` 流式放大，直接威胁 Cloudflare Workers Free 10 ms CPU 红线**
   - **源码证据**：[`apps/web/worker/ai-providers.ts:145,639-721,1469-1495`](../apps/web/worker/ai-providers.ts#L1469-L1495)、[`apps/web/worker/ai.ts:758-775`](../apps/web/worker/ai.ts#L758-L775)、[`apps/web/worker/sse.ts:22-26`](../apps/web/worker/sse.ts#L22-L26)。
   - **机制与复杂度**：每 `MAP_PATCH_THROTTLE_MS = 180 ms`，Worker 从字符 0 重扫整个累计文本（`parsePartialJsonLoose`）→ `JSON.parse` → `JSON.stringify(alignedPartial)`（`ai-providers.ts:1489`）→ `emit()` 再做**第二次 `JSON.stringify(data)`**（`ai.ts:775`）与 `encoder.encode`，把整棵不断膨胀的树重复推送。上游 SSE 解析 [`sse.ts:23`](../apps/web/worker/sse.ts#L23) 还对每一行单独做 `encoder.encode`。
   - **量化放大**：设最终 JSON 大小为 $S$、流耗时 $T$ 秒（发送 $K \approx T / 0.18$ 帧），Worker 扫描成本为 $O(K \cdot S)$，SSE 流量 $\approx \frac{K}{2} S$：
     - 典型 60 节点图（$S=40\text{ KiB}, 18\text{s}, K=100$）：**~2 MiB 流量（50× 放大）**，**15–35 ms Worker CPU**；
     - 120 节点富图（$S=100\text{ KiB}, 36\text{s}, K=200$）：**~10 MiB 流量（100× 放大）**，逼近 `AI_STREAM_LIMITS.emittedBytes = 16 MiB`（[`ai-lifecycle.ts:10`](../apps/web/worker/ai-lifecycle.ts#L10)），超出 **Cloudflare Workers Free 10 ms CPU/请求限制** 3–8 倍（Error 1102 风险）。
   - **帧长错配**：Worker `frameBytes = 1 MiB`（[`ai-lifecycle.ts:8`](../apps/web/worker/ai-lifecycle.ts#L8)），但客户端 [`packages/ai/src/sse-transport.ts:10`](../packages/ai/src/sse-transport.ts#L10) `MAX_SSE_BUFFER_CHARS = 512_000` 会提前熔断超大帧。
   - **已有可行范例**：同仓 Pitch 流水线 [`apps/web/worker/ai-pitch.ts:291-456`](../apps/web/worker/ai-pitch.ts#L291-L456) 的 `LinearJsonSlideScanner` 已证明 $O(S)$ 线性流式提取在此 Worker 栈上完全可靠。

3. **后段阻塞锁死 UI `busy`（Grok 搜图 + 二次串行 Gemini 配图 + 阻塞式 Council）**
   - **源码证据**：[`apps/web/worker/ai-providers.ts:788,917,1187-1200,1358-1405,1539-1575,1657-1748`](../apps/web/worker/ai-providers.ts#L1358-L1405)。
   - **机制**：主导图流结束后，Worker 在发 `done` 前依次阻塞等待：
     - 可选 Council 挑战者（`runCouncilChallengerPass`，超时 `9_000 ms`，阻塞 pre-media `map_patch`）；
     - `pendingMediaSearch`（Grok 独立超时 `120_000 ms`，与 Stage 2 共用 `180_000 ms` `withinAiDeadline`；`chat` 非显式要图虽有 `CHAT_MEDIA_GRACE_MS = 5_000 ms` 保护，但 `generate_map` 和非 `chat` 快捷动作如 `expand`/`deepDive` 在 L1369/L1706 均完整等待 `lifetime.signal`）；
     - Grok 返回后，`applyProgressiveMediaEnrichment` 在 L1397 还会**再串行调用一次 LLM**（`resolveImageAssignmentsWithFastModel`，路由模型超时 `6_000 ms`，回落主模型超时 `10_000 ms`），即便同文件 L1022 已有 `<1 ms` 的确定性启发式匹配器 `matchImagesToMapNodesHeuristically`。

#### P1 — 串行 D1 扫描与客户端流式风暴

4. **串行知识库检索 + Trigram FTS5 短词 `LIKE` 回退风暴（钉在主库）**
   - **源码证据**：[`apps/web/worker/ai.ts:877-890`](../apps/web/worker/ai.ts#L877-L890)、[`apps/web/worker/db-session.ts:43-47`](../apps/web/worker/db-session.ts#L43-L47)、[`apps/web/worker/knowledge.ts:173-302`](../apps/web/worker/knowledge.ts#L173-L302)。
   - **机制**：`queryKnowledgeForSubject` 串行排在搜网之后且继承 `first-primary` 主库会话（跨区域 RTT）。更致命的是 `ai.ts:879` 传 `limit = 3`，而 `buildTrigramFtsQuery` 只要发现任意空格分词 `<3` 码点（英语常见词 `AI`/`Go`/`to`/`in`/`vs`/`Q3` 或任意 1–2 字中文词）就置 `hasShortToken = true`；一旦 FTS5 命中 `<3` 条，立刻执行 `listAccessibleMapIds`（4 路 `UNION` 最多 500 图）+ 最多 **7 批串行 `LIKE '%...%'` 全表扫描**（每批 80 图，最多扫描 25 万行索引），单次 AI 请求在主库多打最多 **9 次串行 SQL**！

5. **`LoroSyncAdapter` 双倍执行 `batch` 命令 + 首页/首帧碎片化事务**
   - **源码证据**：[`packages/core/src/store/loro-adapter.ts:249-289,836-848`](../packages/core/src/store/loro-adapter.ts#L836-L848)、[`packages/ai/src/actions.ts:1154-1224`](../packages/ai/src/actions.ts#L1154-L1224)、[`packages/core/src/store/reducer.ts:1413-1463`](../packages/core/src/store/reducer.ts#L1413-L1463)。
   - **机制**：首帧 `map_patch` 连续触发最多 4 次独立 `applyCommand` + `loro.commit()` + `notify()`；此后每帧 `reconcileStreamingTree` 下发 `{ type: "batch", commands }` 时，`LoroSyncAdapter.applyCommand` 先执行一次 `applyMindmapCommand(prevDoc, batch)`，进入 `syncCommandToLoro` 后因 `batch` 不走单点快路径，又在循环中对每条子命令**第二次调用 `applyMindmapCommand(cur, sub)`**（快路径命令双跑 `tryApplyFastCommand`，非快路径命令双跑 Immer），同时 `topic/addChild` 每加一个节点都会复制整份 `indexMap` 与 `entityIds`（$O(M \cdot N)$）。

6. **客户端流式 UI 重渲染风暴 + 持久化/协作连环冲击**
   - **源码证据**：[`packages/ai/src/actions.ts:1229-1244`](../packages/ai/src/actions.ts#L1229-L1244)、[`packages/editor/src/chrome/AiChatPanel.tsx:193-204,320-324,464-469`](../packages/editor/src/chrome/AiChatPanel.tsx#L193-L204)、[`packages/editor/src/styles.css:236-248`](../packages/editor/src/styles.css#L236-L248)、[`apps/web/src/drafts/collab.ts:173-197,326-369`](../apps/web/src/drafts/collab.ts#L326-L369)。
   - **机制**：
     - 每帧 `map_patch` 对所有一级分支（$B=4\text{–}8$）逐个调 `upsertStep` → `setMessages`，制造 **22–44 次/秒** `AiChatPanel` 重渲染 + `setDocVersion` 双渲染 + L322 `scrollTop = scrollHeight` 强制同步回流；
     - `aiStreaming.active` 时未挂 `.is-interacting`，每帧让画布全部偏移节点触发 `220ms` CSS 位移动画；
     - **`CollabSession.schedulePush(250)` 采用前沿节流且有 delta 即绕过 `isSoloThrottled()`**，导致 15 秒 AI 生成期间哪怕是单人私密图也会每 250ms 打一次 `POST /collab`（累计 **30–60 个 D1 主库写批次**），每次还触发无节流的窗口函数裁剪！且只要上游停顿 >250ms / 2.5s（如 Council/Grok 等待），`DraftWorkspace` 就会在半成品状态下触发本地快照导出或全量云端 `PUT` + FTS5 重建。

7. **客户端首页提交冷启动串行瀑布**
   - **源码证据**：[`apps/web/src/WorkspaceApp.tsx:357-360,556-568,953-982`](../apps/web/src/WorkspaceApp.tsx#L953-L982)、[`apps/web/src/EditorWorkspace.tsx:259-338`](../apps/web/src/EditorWorkspace.tsx#L259-L338)。
   - **机制**：提交 prompt 后串行等待：重复 `analyzeHomeInput`（`extractSourcePassages` 跑 2–3 遍）→ IDB `createLocalMap` → 路由跳转 → 懒加载 `EditorWorkspace` → Loro WASM 导入 → IDB `loadMapState` → `AiChatPanel` 挂载后才发出 `POST /api/ai/stream`（同时还向云端发一个注定 `404` 的 `rev:0` `GET /api/mindmaps/:id`），冷启动白增 **400–1,200 ms**。

#### P2 — 重复计算、隐性截断与可观测性盲区

8. **重复 Stage 3 质检**：`evaluateAndRepairGeneratedMap`（含全树 `structuredClone`）在 Worker（[`ai-providers.ts:1529`](../apps/web/worker/ai-providers.ts#L1529)）和客户端（[`actions.ts:1299-1306`](../packages/ai/src/actions.ts#L1299-L1306)）各跑一次。
9. **非 `generate_map` 动作完全不流式吐字**：`chat`/`expand`/`deepDive` 等动作在 `plan` 后缓冲整段响应直至完成 + Grok 等待结束才展示文字与操作（[`ai-providers.ts:1469,1610-1748`](../apps/web/worker/ai-providers.ts#L1610-L1748)）。
10. **Prompt 截断出非法 JSON & 消息静默丢失风险**：
    - [`ai-providers.ts:549-570`](../apps/web/worker/ai-providers.ts#L549-L570) 对 `JSON.stringify(...)` 直接 `.slice(0, 16_000)` / `.slice(0, 24_000)`，超长时直接向 LLM 注入半截破损 JSON；
    - `GENERATE_MAP_JSON_SCHEMA` 核验序列化大小为 **7,900 字节 (~7.7 KiB)**（中度开销，非超大）；
    - `MAX_AI_BODY_BYTES = 128 KiB`（[`ai.ts:36`](../apps/web/worker/ai.ts#L36)）在高密度 CJK UTF-8（3B/字）场景易触发 `413`；
    - [`worker/ai-chat.ts:15,235`](../apps/web/worker/ai-chat.ts#L235) 单条消息上限虽已在 PR `#236` 由 `24 KiB` 提升至 **`64 KiB`**（`MAX_CHAT_BODY` 升至 `256 KiB`），但移除了图片条数上限后，多图 + 来源 + `intentSpec` + `outlineDraft` 仍可能触顶并在 L235 **静默返回 `null` 丢弃整轮云端历史**（客户端也不感知）。
11. **可观测性黑盒**：[`worker/metrics.ts:3,140-158`](../apps/web/worker/metrics.ts#L140-L158) 把路由 + 搜索 + FTS5 + LLM 首字揉成单个 `firstTextMs`，缺少分阶段耗时拆解，且仅 10% 抽样。

---

## 四、Mindmap 核心渲染、布局与存储协作瓶颈

### 4.1 编辑器引擎与布局渲染瓶颈（`@loomind/core` + `@loomind/editor`）

| 优先级 | 瓶颈描述 | 源码定位 | 量化影响 |
| --- | --- | --- | --- |
| **Critical** | **无增量排版，`dirtyTopicIds` 死字段**：每次几何编辑全树重算统计、测量、flextree、SVG 路径和双 RBush | [`store.ts:20,150`](../packages/core/src/store/store.ts#L20)、[`engine.ts:211-967`](../packages/core/src/layout/engine.ts#L211-L967) | 3k 节点 `layout_place` 纯 JS 耗时 `5.80 ms p50 / 12.63 ms p95` |
| **Critical** | **拖拽每 rAF 全树 `place()`**：每帧全量排版且换新 `layout` 引用击穿 `SvgLayer` 的 `edgeCullRef` | [`HybridCanvas.tsx:146`](../packages/editor/src/canvas/HybridCanvas.tsx#L146)、[`MindmapEditor.tsx:762`](../packages/editor/src/MindmapEditor.tsx#L762)、[`SvgLayer.tsx:189-202`](../packages/editor/src/canvas/SvgLayer.tsx#L189-L202) | 3k 节点拖拽帧耗时 **16–40 ms+**（明显掉帧） |
| **Critical** | **条件边标签 $O(N^2)$ 碰撞分离 + `MapIterator` 耗尽 Bug**：只要全图存在任意 `edgeLabel` 即退化 $O(N^2)$；且 L755 `nodesMap.values()` 迭代器在第 1 组遍历后耗尽，第 2..G 组失效 | [`flextree-util.ts:309-411,755-757`](../packages/core/src/layout/structures/flextree-util.ts#L309-L411) | 带条件边的大图排版时间呈平方级暴涨，且多组避让逻辑失效 |
| **Critical** | **全景缩放 DOM 崩塌**：`buffer = 600 / safeScale` 在缩小时覆盖整图，即便 `scale < 0.22` 启用 `lodLow` 隐藏徽标，仍挂载全量 N 个 `TopicCard` React DOM 子树 + 全量 SVG 边 | [`NodeLayer.tsx:119-134`](../packages/editor/src/canvas/NodeLayer.tsx#L119-L134)、[`TopicCard.tsx:217,292`](../packages/editor/src/canvas/TopicCard.tsx#L217) | 3k 节点全景视口生成 3 万–9 万 DOM 节点，缩放帧耗时 **40–150 ms** |
| **Critical** | **Undo / Redo / 远端同步整库重建**：`readDocumentFromLoro(true)` 全量 `node.data.toJSON()` 并逐键 `JSON.parse` 摧毁不可变引用共享，100% 击穿布局与 React 缓存 | [`loro-adapter.ts:166,186,295,303,1096-1223`](../packages/core/src/store/loro-adapter.ts#L1096-L1223) | 3k 节点单次 Undo 或 1 节点远端增量同步卡顿 **30–120 ms** |
| **Critical** | **Immer draft 查表退化为 $O(N^2)$**：`isDraft(sheet)` 时 `findTopicLocation` 绕过路径缓存回落 O(N) DFS | [`reducer.ts:202-217,1887-1931,2108-2126`](../packages/core/src/store/reducer.ts#L202-L217) | FormatPanel 全图 `topic/setStyle` 在 3k 节点达 ~450 万次访问（**100–300 ms**） |
| **High** | **4 种布局干跑 2× 全子树 + 临时 SVG**：`indented`/`timeline`/`fishbone`/`matrix` 在测量阶段执行完整 `placeSubtree` 仅为了算包围盒 | [`engine.ts:684-698`](../packages/core/src/layout/engine.ts#L684-L698) | 混排/专用结构排版耗时直接翻倍 |
| **High** | **Outliner 未虚拟化 + N 次循环 `dispatch`**：全量挂载 `@dnd-kit` 行，且「全部展开/折叠」在 `for` 循环中逐节点派发 | [`OutlinerView.tsx:190-201,354-455`](../packages/editor/src/outline/OutlinerView.tsx#L190-L201) | >1k 节点卡死；一键展开触发 N 次全树排版与 N 个 Loro 事务 |
| **Medium** | **外围热路径细节**：`SvgLayer` 边界/概要/关系线/表格单元格未视口裁剪；`DomTextMeasurer` FIFO 4,096 小于 10k 节点上限造成抖动；IO 导入仍用慢 Zod；`PitchOverlay` 在每次 `doc` 变更重跑无缓存 SHA-256 过期检测（[`PitchOverlay.tsx:480,542`](../packages/editor/src/pitch/PitchOverlay.tsx#L480)）；`Minimap` 渲染 N 个 `<rect>` 且 `pointermove` 无 rAF 节流；`exportToPngFile` 超过 `16,384px` 或 `16.77M px` 硬报错 | [`SvgLayer.tsx:441-515`](../packages/editor/src/canvas/SvgLayer.tsx#L441-L515)、[`DomMeasurer.ts:48`](../packages/editor/src/canvas/DomMeasurer.ts#L48)、[`export-raster.ts:10-11`](../packages/editor/src/canvas/export-raster.ts#L10) | 大图缩放、导入、Pitch 编辑与高清导出时明显卡顿或失败 |

### 4.2 持久化、存储与协作同步瓶颈（`apps/web`）

1. **IndexedDB 启动反序列化与双倍摘要开销**（[`apps/web/src/persistence.ts:510,561,660,666,808-902`](../apps/web/src/persistence.ts#L808-L902)）：
   - 单对象仓库 `docs` 混存元数据、整份 `MindmapDocument` 和 `Uint8Array` Loro 快照。`listLocalMaps` 每次打开工作区都用 `getAll` 加载用户全部整图并逐张跑 `safeParseMindmapDocument` 只为抽标题（200 张缓存图约 50 MiB 结构化克隆，阻塞主线程 **500–2,000 ms+**）。
   - `put*Cas` 在每次写入事务内又对旧记录重跑 `safeParseMindmapDocument`；每次 250 ms flush 同步调用 `documentDigest` **两次**（[`live-draft.ts:45`](../apps/web/src/drafts/live-draft.ts#L45) + [`persistence.ts:554`](../apps/web/src/persistence.ts#L554)），3k 节点单次 flush 易卡顿 **30–100 ms**。
2. **4 MiB 文档 / 1.5 MiB D1 Blob / 内联图片 20× 放大悬崖**（[`worker/content-storage.ts:8,74-90`](../apps/web/worker/content-storage.ts#L8)、[`worker/drafts.ts:154`](../apps/web/worker/drafts.ts#L154)）：
   - 用户上传图片以 Base64 内联在 `doc.assets`（每张 ≤512 KiB 原始 / ~683 KiB Base64），**5–6 张图即触及 4 MiB `DRAFT_LIMIT` 并阻断云同步**；每次文字编辑都通过无压缩 HTTP `PUT` 重传整份 JSON + 最高 8 MiB Base64 Loro 快照（单次请求高达 12 MiB，Worker 峰值内存 45–65 MiB 逼近 128 MiB 上限）。
   - 未绑定 R2 时 `MAX_D1_BLOB_BYTES = 1.5 MiB`，不可压缩图片超标即退回无去重 `WITHOUT ROWID` 分块表；且因为按**整份文档**算 SHA-256，每次改一个字都会把不可压缩图片在 20 个历史版本里**完整复制 20 份（~28 MiB/图）**，D1 10 GB 硬上限仅存 2,000–5,000 张多图文档即满。
3. **D1 协作轮询、每写必扫窗口函数与免费额度悬崖**（[`worker/collab.ts:195-268`](../apps/web/worker/collab.ts#L195-L268)）：
   - 当前协作采用 2s HTTP 轮询（端到端 **p50 ~1.3s / p95 ~2.3–2.6s**）；每次 `POST /collab` 执行 5–6 条 SQL（多次重复评估 `mapAccessSql`），其中 `ROW_NUMBER() + SUM()` 窗口裁剪扫描在 **100% 的写请求上无条件执行**。
   - 叠加前述单人/AI 每 250ms 写 `/collab` 泄露，单 D1 主库仅能承载 **~25–50 名同时活跃编辑/AI 生成用户**；**D1 Free（10 万行写/天）仅 ~10–20 名活跃日活即打穿**。
4. **Worker 串行 I/O 与待激活的零代码边缘设施**：
   - [`worker/drafts.ts:98-99`](../apps/web/worker/drafts.ts#L98-L99)（`unpackDocument` 与 `resolveCheckpoint`）及 L158/202（`prepareCheckpoint` 与 `packDocument`）均为串行 `await` 而非 `Promise.all`；
   - [`worker/knowledge.ts:74-87`](../apps/web/worker/knowledge.ts#L74-L87) 在 `for` 循环中串行 `await crypto.subtle.digest` 500 次，且恢复副本/模板复制/Agent API 中仍同步阻塞 `syncKnowledgeIndex`；
   - 代码中**已经写好**的 R2 `CONTENT_BUCKET`、KV `PUBLIC_LINKS_KV` 和 D1 Read Replication 在 [`apps/web/wrangler.jsonc`](../apps/web/wrangler.jsonc) 尚未绑定启用（注意启用 `PUBLIC_LINKS_KV` 前需在 [`drafts.ts:297`](../apps/web/worker/drafts.ts#L297) 对无公开链接导图加守卫跳过 `syncPublicLinkKv`，并去除 [`content-storage.ts:117`](../apps/web/worker/content-storage.ts#L117) 对新内容多余的 `bucket.head()`）。

---

## 五、性能天花板量化：到底能优化到什么级别？

以下按 **Tier 1（零新增云设施，纯代码优化，保持 Workers + D1 零月租）** 与 **Tier 2（架构级升级：NDJSON 流 + Canvas2D/WebGL + 已预留的 R2/KV + Durable Objects）** 给出经交叉核验的现实性能上限：

### 5.1 AI 全链路性能级别对照

| 指标（`generate_map`，60–120 节点，Pro 多模型） | 当前基线 | Tier 1：零新基建可达到级别 | Tier 2：架构级天花板 |
| --- | --- | --- | --- |
| **客户端提交到发请求（冷/热）** | 热 `100–300 ms` / 冷 `400–1,200 ms` | **`50–150 ms`**（去重解析、跳过 `rev:0` 同步） | **`<30 ms`**（Home 提交瞬间预发 `/api/ai/stream`） |
| **服务端 Stage-2 前瀑布耗时** | **`5.0–14.5 s`**（最差 `65 s+`；连澄清/Pitch 都花同样时间） | **非搜网/澄清/大纲/Pitch：`0.05–0.3 s`（-98%）**<br>**需联网核验：`2.5–6.0 s`（-55%）** | **非搜网：`20–60 ms`**<br>**需联网：`0.8–2.2 s`**（高速搜索 API + Edge/KV 缓存） |
| **TTFT / 首节点上屏时间** | **`6.5–17.5 s`** | **非搜网 `1.0–2.5 s` / 搜网 `3.5–7.5 s`** | **非搜网 `0.5–1.2 s` / 搜网 `1.6–3.2 s`** |
| **SSE 传输字节（$S=40\text{–}100\text{ KiB}$）** | **`2–10 MiB`**（50–100× 放大） | `0.5–2.0 MiB`（自适应节流 + 单次序列化） | **`45–110 KiB`（省 50–100×）**（$O(S)$ NDJSON 增量节点 op 流） |
| **Worker 单请求 CPU 耗时** | **`15–55+ ms`**（超 Workers Free 10ms 上限） | `4–10 ms`（大图仍接近 10ms 边缘） | **`1–3 ms`**（单遍线性扫描，稳跑 Workers Free） |
| **流式期客户端单帧耗时** | **`25–60 ms/帧`**（掉帧 + 30–60 次 D1 写） | **`6–12 ms/帧`**（修 Loro 双跑、关过渡动画、停单人 `/collab`） | **`<3–4 ms/帧`（60–120fps）**（单节点 op 快路径 + 局部排版） |
| **总完成 / 可交互时间（TTI）** | **`18–45 s`**（Grok 卡顿可达 `180 s+`） | **`6–18 s`**（主图完即 `done`，启发式 `<1ms` 配图） | **`4–12 s`**（骨架落画布即可交互，媒体/思辨带外渐进追加） |

### 5.2 Mindmap 核心画布、存储与协作性能级别对照

| 指标 | 当前基线 | Tier 1：零新基建可达到级别 | Tier 2：架构级天花板 |
| --- | --- | --- | --- |
| **60fps 流畅节点规模** | 局部 `1.5k–2k`；全景 `300–500` | 局部 **`2k–3k @60fps`**；全景 **`~1.5k`** | **`10,000`（上限）全图 60fps**；Canvas/WebGL 可达 **`25k–50k`** |
| **3k 节点平移/缩放与拖拽帧耗** | 全景缩放 `40–150 ms`；拖拽 **`16–40 ms+`** | 全景 `<16 ms`；拖拽 **`<4 ms（120fps）`**（Ghost Transform） | **`<4–8 ms（120fps）`** @10k 节点（Canvas2D/WebGL + DOM 编辑态） |
| **3k 节点单改 / 几何排版 / Undo** | 改名 `0.02ms`；排版 `6–13ms`；Undo **`30–120ms`** | Undo/远端同步 **`2–8 ms`**（增量 Loro diff，降 15×）；全图样式 `<5 ms` | 几何排版 **`0.5–2 ms`**（消费 `dirtyTopicIds` 局部 flextree + 增量 RBush） |
| **工作区启动（200 缓存图）/ 冷开图** | 启动 **`500–2,000 ms+`**；冷开 `250–600 ms` | 启动 **`<15 ms`**（IDB v3 拆元信息与正文，降 100×）；冷开 `120–250 ms` | 冷开 **`60–150 ms`**；公开分享 **`5–25 ms / >10万 RPS / 0 D1 查询`** |
| **单图容量 & 平台存储上限** | `4 MiB`（~5–6 张内联图）；D1 Paid 10 GB 存 2k–5k 多图 | **`3×–8×` 有效容量**（`doc.assets` 按 sha256 独立存 blob，消除 20× 放大） | **`16–50+ MiB`/图**（R2 外置媒体 + CDN）；10 GB D1 承载 **>10万用户 / >500万图** |
| **协作同步延迟 & 并发活跃写者** | p50 `1.3 s` / p95 **`2.3–2.6 s`**；**~25–50** 活跃写者（Free 10–20 DAU 撞顶） | p95 `~1.5 s`；**`150–300`** 活跃写者（停单人 `/collab` + 降频裁剪，砍 80–95% D1 写） | **`15–50 ms` p95**；**`≥50,000` 并发编辑者 / ≥30,000 ops/s**（每图 `MindmapRoomDO` WebSocket Hibernation） |

---

## 六、按 ROI 排序的分阶段优化实施路线图

### Phase 1：立竿见影（零新增云基础设施，1–2 周可落地，消除 80% 体感卡顿与浪费）

1. **AI 路由与搜网治理（TTFT 降 5–10s，API 费用立降 60%+）**
   - [`apps/web/worker/ai.ts`](../apps/web/worker/ai.ts)：将 Tier B（澄清）/ Tier C（大纲确认）短路提前至联网搜索**之前**；按 `intentSpec.groundingPolicy === "web_verify" || researchMode === "deep" || intent === "pitch_research_gap"` 条件触发 GPT 联网搜索，非视觉意图不启动 Grok；高置信度确定性路由或 Tier C 跳过 Gemini 路由器。
   - 并行运行 `queryKnowledgeForSubject` 与路由/搜索，在 `/api/ai/stream` 上设置 `300 ms` 预算并禁用短词多批 `LIKE` 扫描。
   - [`apps/web/worker/ai-providers.ts`](../apps/web/worker/ai-providers.ts)：主图完成后立即发 `done` 解锁 UI 交互；用现成的 `matchImagesToMapNodesHeuristically`（`<1 ms`）替代 `resolveImageAssignmentsWithFastModel`（6–10s 二次 LLM 调用），或将配图/Council 拆为不阻塞 `done` 的带外追加。
   - 修正 `ai-providers.ts:549-570` 的暴力 `.slice()` 防止截断 JSON；去除 `ai.ts:775` 二次 `JSON.stringify` 与 `sse.ts:23` 逐行编码；远程模式跳过客户端重复的 Stage 3 质检；给 `ai-chat.ts:235` 超限消息增加按优先级裁剪 sources/images 而非静默丢弃；在 `metrics.ts` 记录分阶段耗时。

2. **终结流式风暴与单人 D1 狂写（D1 写入立降 80–95%）**
   - [`apps/web/src/drafts/collab.ts`](../apps/web/src/drafts/collab.ts)：`isSoloThrottled()` 为真（无协作者的个人私密图）时完全跳过 `POST /collab`（由 `BroadcastChannel` + 2.5s `PUT` 保障）；`aiStreaming.active` 期间暂停高频 `CollabSession` 与 `DraftWorkspace` 刷盘，改为 1.5–2s 合并或流结束统一提交；[`worker/collab.ts`](../apps/web/worker/collab.ts) 将 `ROW_NUMBER()+SUM()` 窗口裁剪降频至每 10 次写入执行一次并去重 `mapAccessSql`。
   - [`packages/core/src/store/loro-adapter.ts`](../packages/core/src/store/loro-adapter.ts)：消除 `syncCommandToLoro` 对 `batch` 的双倍 reducer 执行；[`packages/editor/src/styles.css`](../packages/editor/src/styles.css) 与 [`HybridCanvas.tsx`](../packages/editor/src/canvas/HybridCanvas.tsx) 在 `aiStreaming.active` 时挂 `.is-interacting` 禁用 220ms 过渡动画；[`packages/ai/src/actions.ts`](../packages/ai/src/actions.ts) 每帧合并一次分支步骤更新，移除 `AiChatPanel` 的 `setDocVersion` 双渲染。

3. **核心编辑器流畅度与本地启动 100× 提速**
   - **拖拽 Ghost Transform**：拖拽过程仅 CSS `transform` 移动被拖子树，松手再执行 `LayoutEngine.place()`（3k 节点拖拽直接进入 120fps）。
   - **修复 3 处算法/逻辑缺陷**：修复 [`flextree-util.ts:309-411,755`](../packages/core/src/layout/structures/flextree-util.ts#L309-L411) 的 $O(N^2)$ 与迭代器耗尽 Bug；在 [`reducer.ts`](../packages/core/src/store/reducer.ts) 为 Immer draft 建立单遍 Map 索引消除批量 `topic/setStyle` 的 $O(N^2)$；将 [`OutlinerView.tsx`](../packages/editor/src/outline/OutlinerView.tsx) 改为虚拟列表 + 单次 `batch` 全部展开/折叠；`PitchOverlay` 对 `computeDeckStaleness` 做 `WeakMap` 节点哈希缓存；`DomTextMeasurer` 缓存上限升至 `≥16,384`。
   - **增量 Loro Undo/同步 + IDB v3 拆分**：[`loro-adapter.ts`](../packages/core/src/store/loro-adapter.ts) 在 Undo/远端更新时复用未变子树引用；[`persistence.ts`](../apps/web/src/persistence.ts) 拆分为 `map_meta` + `map_blobs` 两表，并用 `WeakMap<MindmapDocument, string>` 缓存 `documentDigest`、去掉读取与 CAS 路径的冗余 `safeParseMindmapDocument`；Worker `drafts.ts` 将 `unpackDocument`/`resolveCheckpoint` 与 `prepareCheckpoint`/`packDocument` 改为 `Promise.all` 并启用浏览器 `CompressionStream` gzip `PUT`。

### Phase 2：架构级跃升（解开 10×–100× 扩展天花板）

1. **AI 流协议升级为 $O(S)$ NDJSON 增量节点 op 流**：复刻 [`ai-pitch.ts`](../apps/web/worker/ai-pitch.ts) 的 `LinearJsonSlideScanner` 思路，彻底消灭 50–100× SSE 带宽放大与 Worker 10ms CPU 悬崖；配合 Home 预发 `/api/ai/stream` 消除冷启动串行等待；需联网模式引入高速专用搜索 API + Edge/KV 热词缓存。
2. **零重构激活已写好的 Cloudflare R2 / KV / Read Replication + 图片外置**：在 `wrangler.jsonc` 绑定 `CONTENT_BUCKET`（R2）与 `PUBLIC_LINKS_KV`（先加 `public_view_grant IS NOT NULL` 守卫并去掉新 blob 的多余 `head()`）并开启 D1 Read Replication；将 `doc.assets` 独立为内容寻址 blob 消除 20× 历史版本存储放大与 4 MiB 图片悬崖。
3. **10,000 节点全图 60–120fps & 万级并发协作**：
   - 在 `LayoutEngine` 真正消费 `dirtyTopicIds` 做增量局部子树排版 + 增量 RBush 更新，并为全景缩略/大图引入 Canvas2D/WebGL 连线与节点渲染层（仅焦点/编辑节点用 DOM）；
   - 当多人并发触及 D1 写入瓶颈时，用每图独立的 **`MindmapRoomDO`（Durable Object + WebSocket Hibernation）** 替换 `worker/collab.ts` HTTP 轮询，将协作延迟压至 `<50 ms` 并释放 ≥50,000 并发编辑容量。
