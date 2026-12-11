# Office 文档与 YouTube 视频集成技术与产品方案

- **日期**：2026-12-11
- **代码基线**：`main @ a1442f7`
- **适用范围**：`@loomind/core`（OOXML 解码器、引用与导入契约）、`@loomind/ai`（来源切段、时间戳识别与意图引导）、`@loomind/editor`（前端 YouTube 悬浮小窗播放器、节点/证据抽屉触发、导入对话框）、`apps/web`（首页创作流、`_headers` CSP/Referrer 策略、Worker 私有资料搜网分流）
- **文档定位**：面向后续开发排期的架构设计规格与分阶段实施蓝图（本 PR 仅交付方案文档，不包含功能实现或线上变更）。

---

## 1. 背景与核心结论

### 1.1 架构红线（为什么不能照搬传统后端方案）

Loomind 在演进中确立了极简、零固定云费的边缘架构约束（参见 [`apps/web/wrangler.jsonc`](../apps/web/wrangler.jsonc)、[`docs/MULTI_MODEL_SETUP.md`](MULTI_MODEL_SETUP.md) 与历史提交 `#185` / `#187` / `#188` / `#220`）：

1. **纯 Cloudflare Workers + D1**：生产不依赖 R2、KV、Durable Objects、独立转码/爬虫代理或云端 OCR 服务。
2. **文档体积预算**：单张导图云同步上限 4 MiB UTF-8 JSON，AI 请求体上限 128 KiB（[`docs/AI_STREAM_LIMITS.md`](AI_STREAM_LIMITS.md)），最多携带 24 段 `sourcePassages`。
3. **已有成熟底座可复用**：
   - `fflate` 已内置于 [`packages/core/package.json`](../packages/core/package.json) 与 [`apps/web/package.json`](../apps/web/package.json)，且 [`packages/core/src/io/xmind.ts`](../packages/core/src/io/xmind.ts) 已实现带防炸弹限额的流式 ZIP 解压与安全 XML 实体解码；
   - 节点模型已内置 `href` 与一等证据溯源字段 `TopicProvenance` / `TopicCitation`（[`packages/core/src/model/document.ts`](../packages/core/src/model/document.ts)），编辑器已有 [`EvidenceDrawer.tsx`](../packages/editor/src/chrome/EvidenceDrawer.tsx)；
   - 首页创作流 [`apps/web/src/home-composer.ts`](../apps/web/src/home-composer.ts) 已打通长文切段生成 `sourcePassages` 的端到端链路。

### 1.2 核心战略判断

| 集成方向 | 结论 | 核心实现原则 | 明确不做（Anti-Goals） |
| --- | --- | --- | --- |
| **Office 文档（`.docx` / `.pptx` / `.xlsx`）** | **高优先级引入** | **100% 浏览器本地解析**（复用 `fflate` 解压 OOXML）→ 支持「按文档结构直导导图」与「切分为带坐标 `sourcePassages` 交给 AI 提炼并落盘 `EvidenceDrawer` 溯源」；原始文件不上传服务器 | 不做老旧二进制 `.doc/.ppt/.xls`；不做扫描件/图片 OCR；不做云端文件托管或原文件持久化 |
| **YouTube 视频（前端悬浮小窗 + 字幕时间戳）** | **高性价比引入** | ① **编辑器外层悬浮小窗（Mini-Player）**，点击节点 `href` 或 `EvidenceDrawer` 中的 YouTube 链接直接原位/带时间戳播放；<br>② **前端识别粘贴的 YouTube 字幕 / `.srt` / `.vtt`**，自动提取时间戳并拼接 `https://youtu.be/<id>?t=<sec>` 溯源链接 | 不在 Worker 端自建 YouTube 反爬/字幕抓取器；不做音频下载与 ASR 转写；绝不把 `<iframe>` 塞进画布节点 `TopicCard` |

---

## 2. 总体协同架构

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                        浏览器客户端（零原文件上传）                         │
│                                                                            │
│  [1. Office 文档解析器 (@loomind/core/io/office)]                          │
│    .docx / .pptx / .xlsx ──▶ fflate 有界解压 ──▶ OOXML 结构解析            │
│      ├─ 路径 A（直导）：标题树 / 幻灯片树 / 工作表树 ──▶ MindmapDocument    │
│      └─ 路径 B（AI 提炼）：带 locator (§/Slide/Sheet!Range) 的 24 段摘要    │
│                                                                            │
│  [2. YouTube 字幕与链接解析 (@loomind/ai/intent + @loomind/editor)]        │
│    • 粘贴字幕 / 导入 .srt .vtt ──▶ 时间戳切段 (locator: "12:34")           │
│    • 关联视频 URL ──▶ 自动生成带 ?t=754 的 TopicCitation.url               │
│                                                                            │
│  [3. 前端悬浮视频小窗 (FloatingYouTubePlayer @ MindmapEditor 外层)]        │
│    • 挂载于画布外层（与 EvidenceDrawer 同级），不随缩放/RBush 裁剪销毁      │
│    • 严格解析 11 位 videoId + 非负 start 秒，仅拼 youtube-nocookie.com     │
│    • 支持拖拽、缩放、折叠胶囊、跨节点无缝跳转时间戳、外链兜底               │
└───────────────────────────────────────┬────────────────────────────────────┘
                                        │ POST /api/ai/stream (<= 128 KiB)
                                        │ 携带 sourcePassages + groundingPolicy
                                        ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   Cloudflare Worker (apps/web/worker/ai.ts)                │
│                                                                            │
│  • 私有资料分流护栏：当请求携带私有文档 sourcePassages 且策略为            │
│    `user_sources_only` 时，允许显式跳过强制公网搜索（防机密外泄与结果污染）│
│  • 保持既有 128 KiB 请求体预算、配额扣减/退款与 Stage 3 幻觉引用核验       │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Office 文档集成方案（`.docx` / `.pptx` / `.xlsx`）

### 3.1 为什么采用纯前端 OOXML 解码

- **零新增云依赖与零存储成本**：原始 Office 文件（动辄 5–20 MiB）留在用户浏览器内存中解析，绝不进入 D1 4 MiB 文档或 Worker 内存。
- **零新增重型第三方库**：三种格式均为标准 OpenXML ZIP 包（`[Content_Types].xml` + 关系 XML + 正文 XML），可直接复用 `packages/core` 已有的 `fflate` 流式有界解压方案，保持 `@loomind/core` 零外部运行时膨胀且兼容 SDK 打包（`pnpm run test:packages`）。
- **隐私安全**：用户上传公司内部 PRD、财报或方案 PPT 时，仅提炼后的结构化文本进入当前会话（且在“仅基于文档”模式下不发送关键词至公网搜索引擎）。

### 3.2 模块划分与格式映射规范

在 `packages/core/src/io/` 新增共享基础设施与解码模块：

1. **抽出共享安全工具 `packages/core/src/io/zip-xml.ts`**（复用并抽象 [`xmind.ts`](../packages/core/src/io/xmind.ts#L635-L715) 已有逻辑）：
   - **ZIP 炸弹防护硬限额**：
     - 单文件上传体积上限：`24 MiB`；
     - 最大条目数：`512`（Office 媒体资源多，需仅白名单读取目标 XML 条目，直接跳过 `word/media/*`、`ppt/media/*`、`xl/media/*` 二进制大文件，不解压媒体字节）；
     - 单个 XML 条目解压上限：`4 MiB`；所有白名单 XML 解压总量上限：`16 MiB`；
     - 路径穿越校验（拒绝含 `..`、绝对路径或非预期前缀的条目）。
   - **XML 实体安全解码**：仅解析文本节点与受控属性，**严禁**解析外部实体（XXE）或执行任何内联脚本，同时将 `<!DOCTYPE` / `<!ENTITY` 声明直接拒绝或剥离。

2. **三种格式的解析与导图映射契约（`packages/core/src/io/office.ts`）**：

| 格式 | 读取的白名单 XML 条目 | 提取内容 | 直接建图默认结构 | AI 溯源 `locator` 格式 |
| --- | --- | --- | --- | --- |
| **Word (`.docx`)** | `word/document.xml`、`word/styles.xml`、`word/numbering.xml`（可选） | 按 `w:pStyle`（`Heading1..Heading6` / 中英文标题样式名）构建层级树；正文段落与表格文本（`w:tbl`）归属最近标题；自动跳过页眉页脚噪音 | `mindmap` / `logic`（按标题层级生成节点，正文挂为 `note` 或子节点） | `§2.1` 或 `H2: 架构设计` |
| **PowerPoint (`.pptx`)** | `ppt/presentation.xml`、`ppt/_rels/presentation.xml.rels`、`ppt/slides/slide*.xml`、`ppt/notesSlides/notesSlide*.xml` | 按演示文稿真实播放顺序读取每页标题（`p:ph type="title"/"ctrTitle"`）、要点正文与演讲者备注（`notesSlide`） | `logic` / `timeline`（每页幻灯片为一个主分支，正文为子主题，演讲备注写入 `topic.note`） | `Slide 4` / `Slide 4 (Notes)` |
| **Excel (`.xlsx`)** | `xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、`xl/sharedStrings.xml`、`xl/worksheets/sheet*.xml` | 还原 `sharedStrings` 索引与行/列坐标；将首行识别为列头，后续行转为带 `TopicProperty`（最多 8 列，契合 `MindmapTopic.properties`）的记录节点；超过 150 行时按分块摘要截断并给出诊断提示 | `treeTable` / `matrix`（多 Sheet 映射为多 `MindmapSheet`，上限遵循 `MAX_SHEETS_PER_DOCUMENT`） | `Sheet1!A1:F25` |

3. **统一诊断与解析输出结构**：

```ts
export type OfficeFileFormat = "docx" | "pptx" | "xlsx";

export interface OfficePassage {
  id: string;
  sourceName: string;
  sourceKind: "office";
  locator: string;          // e.g. "Slide 4", "§2.1 成本评估", "Sheet1!A1:E20"
  quote: string;            // <= 800 chars，对齐 Worker sourcePassages 单段上限
}

export interface OfficeParseReport {
  format: OfficeFileFormat;
  fileName: string;
  sectionCount: number;     // 标题节数 / Slide 页数 / Sheet 数量
  extractedChars: number;
  truncated: boolean;
  warnings: string[];       // 如：加密文档、含纯图/扫描页未做 OCR、超出节点/行数上限已截断
}

export interface OfficeParseResult {
  document: MindmapDocument;     // 供「按文档结构直接建图」使用，必过 MindmapDocumentSchema + validateDocumentInvariants
  passages: OfficePassage[];     // 供「AI 深度提炼（带 EvidenceDrawer 溯源）」使用，上限 24 段
  recommendedStructure: MindmapStructure;
  report: OfficeParseReport;
}
```

### 3.3 数据模型与协议兼容性扩展

当前 [`packages/core/src/model/document.ts`](../packages/core/src/model/document.ts#L134-L145) 与 [`packages/core/src/model/schema.ts`](../packages/core/src/model/schema.ts#L157-L171) 中 `TopicCitation.sourceKind` 枚举为 `"pdf" | "web" | "text" | "search"`，Worker [`apps/web/worker/ai.ts`](../apps/web/worker/ai.ts#L429-L430) 接收的 `sourcePassages[].sourceKind` 为 `"pdf" | "web" | "text"`。

- **向后兼容方案**：
  - 方案 A（推荐）：在 `TopicCitationSchema` 与 `WorkerSourcePassage` 的 `sourceKind` 枚举中平滑新增 `"office"` 与 `"video"`，同时为旧版消费者（或无法识别新枚举的调用方）在 `EvidenceDrawer` 中保留默认图标回退。
  - 若需要严格保持 `@loomind/core` v0.1 枚举不变，也可以在过渡期将 Office 映射为 `"text"`、YouTube 映射为 `"web"`，通过 `locator` 前缀（`Slide 4`、`03:25`）区分；待统一发版时再升级联合类型。**建议一步到位扩展枚举并补充兼容性单测，因为历史文档只增不删枚举值完全向后兼容。**

### 3.4 与现有 AI 管线的关键衔接：私有文档防外泄策略

当前 [`apps/web/wrangler.jsonc`](../apps/web/wrangler.jsonc#L22) 默认开启 `PRO_WEB_SEARCH_REQUIRED=true`，[`apps/web/worker/ai.ts`](../apps/web/worker/ai.ts#L813-L817) 会在每轮真实 Pro 请求前强制触发主模型联网搜索。

针对用户导入的私有 Office 文档，如果不调整该策略会带来三个问题：
1. **隐私风险**：把内部 PRD / 财报里的项目代号发往公网搜索；
2. **内容污染**：公网泛百科结果冲淡或覆盖用户文档本身的事实；
3. **无谓延迟**：多等待数秒到数十秒的联网检索。

**设计规范**：
- 前端提交 Office 文档 AI 提炼时，提供两种清晰模式开关（默认选 1）：
  1. **「仅依据文档（推荐 · 保护隐私）」**：传递 `userIntentHints: { groundingPolicy: "user_sources_only", researchMode: "off" }`；
  2. **「文档 + 联网补充」**：传递 `userIntentHints: { groundingPolicy: "web_verify", researchMode: "auto" }`。
- Worker 侧（[`apps/web/worker/ai.ts`](../apps/web/worker/ai.ts#L813-L818)）：
  - 当且仅当 `req.sourcePassages?.length > 0` **且** 显式声明 `groundingPolicy === "user_sources_only"`（且未要求强制联网）时，允许跳过 `searchWithProGateway`，将 `measurement.intent({ groundingUsed: "user_sources" })` 记账，同时在 `meta` / `step` 事件中清晰告知前端「本次仅基于上传文档生成，未执行公网搜索」。
  - 普通纯文本提问依然 100% 维持 `PRO_WEB_SEARCH_REQUIRED=true` 的既有生产行为，不影响现有单测（`ai-required-search.test.ts`）。

### 3.5 前端入口与交互流

1. **首页创作框（[`WorkspaceApp.tsx`](../apps/web/src/WorkspaceApp.tsx#L771-L777) & [`file-import.ts`](../apps/web/src/file-import.ts)）**：
   - 将文件选择器和拖拽上传扩展支持 `.docx, .pptx, .xlsx`（同时明确对 `.doc/.ppt/.xls` 弹出友好转换引导，而非静默报错）；
   - 选择 Office 文件后弹出轻量预检卡（参考现有 XMind 诊断卡样式）：展示解析出的章节/页数/工作表数、截断或纯图警告，并提供双按钮：
     - **「按文档结构直接建图」**（0 AI 额度，毫秒级打开画布）；
     - **「AI 智能提炼与重组」**（附带“仅依据文档 / 结合联网补充”勾选，生成带 `EvidenceDrawer` 溯源的导图）。
2. **编辑器内导入（[`ImportModal.tsx`](../packages/editor/src/chrome/ImportModal.tsx)）**：
   - 支持直接导入 `.docx/.pptx/.xlsx` 转为结构化导图（替换前保留现有二次确认与诊断报告）。
3. **异常与边界兜底**：
   - 加密/受密码保护的 Office 文档（OLE2 头部 `D0 CF 11 E0` 而非 ZIP `50 4B`）：明确提示「不支持加密或旧版二进制 Office 文档，请先解除密码或另存为 `.docx/.pptx/.xlsx`」；
   - 提取文本低于 20 字（如全图扫描 PPT/Word）：提示「未检测到可提取文字（当前不支持图片 OCR）」。

---

## 4. YouTube 视频集成方案（前端悬浮小窗 + 字幕时间戳闭环）

### 4.1 设计原则：为什么必须是“画布外层悬浮小窗”

1. **严禁把 `<iframe>` 放进 [`TopicCard.tsx`](../packages/editor/src/canvas/TopicCard.tsx)**：
   - 画布使用 CSS 缩放平移 + RBush 视口裁剪，节点移出视口即卸载 DOM，嵌入节点的视频会频繁重载丢进度；
   - 跨域 iframe 会吞噬画布滚轮缩放与拖拽手势；
   - 导出 SVG / PNG / PDF / PPTX 无法序列化跨域 iframe。
2. **挂在 [`MindmapEditor.tsx`](../packages/editor/src/MindmapEditor.tsx#L903-L909) 外层（与 `EvidenceDrawer` 同级）**：
   - 缩放/平移画布、编辑节点、切换大纲视图或切换多 Sheet 时视频全程不中断；
   - 导图数据模型完全干净，不污染任何导出格式；
   - 公开只读分享页 [`ReadOnlyMap.tsx`](../apps/web/src/ReadOnlyMap.tsx) 自动获得同等的小窗回看体验。

### 4.2 URL 规范化与安全白名单（Zero-Trust Parser）

在 `packages/editor/src/chrome/youtube-utils.ts` 实现纯函数解析器：

- **允许识别的域名**：`youtube.com`、`www.youtube.com`、`m.youtube.com`、`music.youtube.com`、`youtu.be`、`www.youtube-nocookie.com`。
- **允许识别的路径形态**：
  - `/watch?v=<id>`
  - `/shorts/<id>`
  - `/live/<id>`
  - `/embed/<id>`
  - `youtu.be/<id>`
- **严格校验规则**：
  - `videoId` 必须严格匹配 `/^[A-Za-z0-9_-]{11}$/`；
  - 时间戳支持 `t` / `start` 参数（解析纯秒数 `125` 以及复合格式 `1h2m3s` / `12m34s`，限制范围 `0 .. 86400`）；
  - **永远不把用户输入 URL 直接赋给 `iframe.src`**，一律由白名单拼接：
    ```text
    https://www.youtube-nocookie.com/embed/${videoId}?start=${startSec}&autoplay=1&rel=0&modestbranding=1
    ```
  - 同时生成标准外链兜底地址：`https://www.youtube.com/watch?v=${videoId}${startSec > 0 ? `&t=${startSec}s` : ""}`。

### 4.3 CSP 与 `Referrer-Policy` 关键配置（必避大坑）

当前 [`apps/web/public/_headers`](../apps/web/public/_headers#L4-L7) 存在两处直接影响 YouTube 嵌入的响应头，落地时必须同步调整：

1. **CSP `frame-src` 扩展**：
   - 现状：`frame-src https://accounts.google.com https://challenges.cloudflare.com;`
   - 调整为：`frame-src https://accounts.google.com https://challenges.cloudflare.com https://www.youtube-nocookie.com;`
   - **V1 不引入 `https://www.youtube.com/iframe_api`**，因此**无需放宽 `script-src`**，保持最小安全面。
2. **`Referrer-Policy` 避坑（防止 YouTube Error 153）**：
   - 现状：`_headers` 第 4 行全局设置为 `Referrer-Policy: no-referrer`。当浏览器向 `youtube-nocookie.com/embed/*` 发请求时若不携带 `Referer`，YouTube 播放器在较多地区和视频上会直接报 **Error 153 / 视频不可用**。
   - 解决方案：
     - 在小窗 `<iframe referrerPolicy="strict-origin-when-cross-origin" ...>` 上显式声明 Referrer 策略（仅发送站点 Origin，不泄漏 `/app/:id` 或 `/view/:id` 路径与分享 token，安全边界清晰）；
     - 将 [`apps/web/public/_headers`](../apps/web/public/_headers#L4) 静态页面头调整为 `Referrer-Policy: strict-origin-when-cross-origin`（保持 [`apps/web/worker/http.ts`](../apps/web/worker/http.ts#L16) 的 API 响应头不变，或与现有隐私审计确认无邀请凭证经路径泄漏后同步放行）；在 Chromium + WebKit 下实测真实播放请求头确保 `Referer` 为纯 Origin 且无 Error 153。

### 4.4 悬浮小窗组件设计（`FloatingYouTubePlayer.tsx`）

挂在 [`MindmapEditor.tsx`](../packages/editor/src/MindmapEditor.tsx) 内部根容器下，由编辑器内部轻量 React state 驱动（**不写入文档 JSON、不参与 Loro CRDT 同步、不影响 Undo 栈**）：

```ts
export interface ActiveVideoPlayerState {
  videoId: string;
  startSec: number;
  title?: string;
  sourceTopicId?: string;
  canonicalUrl: string;
  /** 递增 nonce，确保连续两次点击同一 videoId + 同一 startSec 时仍可重新定位播放 */
  seekNonce: number;
}
```

#### 核心交互与细节要求
1. **窗口形态**：
   - **标准态**：默认 `360 × 203`（16:9），固定在右下角上方（自动避让 `Minimap` 与 `CanvasDock`，当右侧 `AiChatPanel` / `FormatPanel` / `EvidenceDrawer` 打开时自动左移避让）；
   - **大窗态**：一键切换 `560 × 315`（用于看清视频里的代码/图表）；
   - **折叠胶囊态**：收起为一个轻薄标题条（不中断或按需暂停，方便腾出完整画布空间）；
   - **关闭**：一键销毁 iframe 释放内存与音频焦点。
2. **无卡顿拖拽（防 iframe 吞噬事件）**：
   - 仅通过顶部标题栏拖拽定位（支持鼠标与触控 Pointer Events，限制在编辑器容器可视边界内）；
   - 在 `isDragging === true` 期间，给 `<iframe>` 叠加一层透明 `pointer-events-auto` 遮罩或设置 `iframe` `pointer-events: none`，避免光标滑入跨域 iframe 时丢失 `pointermove`/`pointerup` 事件。
3. **无障碍与兜底**：
   - 标题栏常驻 **「定位到来源节点」**（若由某节点触发）与 **「在 YouTube 打开 ↗」** 按钮（应对禁止嵌入的版权视频或网络受限场景）；
   - 键盘 `Escape` 在焦点位于小窗内时可收起或关闭；
   - 移动端（`< 768px`）：提供顶部紧凑折叠条（点击展开 16:9 顶栏播放器或外链打开），避免悬浮窗遮死小屏画布。
4. **SDK 宿主可控性（`@loomind/editor`）**：
   - 在 `MindmapEditorProps` 新增可选属性 `enableVideoPreview?: boolean`（Web App 默认 `true`，外部 SDK 嵌入默认 `true` 或允许宿主按自身 CSP 显式关闭为 `false`；关闭时退回普通 `target="_blank"` 外链，零破坏性）。

### 4.5 触发入口与「字幕粘贴 → 时间戳回跳」闭环

1. **三处自然触发点**：
   - **画布节点外链（[`TopicCard.tsx`](../packages/editor/src/canvas/TopicCard.tsx#L618-L636)）**：当 `topic.href.kind === "url"` 命中 YouTube URL 时，渲染播放图标按钮，点击唤起/更新小窗（同时保留右键/辅助操作外链打开）；
   - **证据溯源抽屉（[`EvidenceDrawer.tsx`](../packages/editor/src/chrome/EvidenceDrawer.tsx#L158-L168)）**：当 `citation.url` 为 YouTube 链接时，提供「▶ 小窗定位播放（如 `12:34`）」按钮与普通外链并排；
   - **超链接编辑弹窗（[`TopicRichEditorDialog.tsx`](../packages/editor/src/chrome/TopicRichEditorDialog.tsx#L60-L80)）**：当用户粘贴 YouTube URL 时，自动识别并显示轻量预览徽标（含提取出的时间点 `mm:ss`），可选快捷微调起始秒数。
2. **YouTube 字幕粘贴 & `.srt` / `.vtt` 导入（零反爬、100% 稳定）**：
   - 在 [`packages/ai/src/intent.ts`](../packages/ai/src/intent.ts) / [`apps/web/src/home-composer.ts`](../apps/web/src/home-composer.ts) 增加时间戳转录本识别器：
     - 兼容 YouTube 网页“显示转录文本（Show transcript）”直接复制的多行格式（如 `0:00\nIntro...\n1:24\nKey point...` 或 `00:12:34 Text`）；
     - 兼容导入 `.srt` / `.vtt` 字幕文件（纯文本解析，无外部依赖）。
   - 若输入中同时包含一条 YouTube URL（用户贴在首行或末尾），切段生成 `sourcePassages` 时自动为每段填充：
     - `sourceKind: "video"`
     - `locator: "12:34"`
     - `url: "https://youtu.be/<videoId>?t=754"`
   - AI 生成导图后，每个核心节点自动带上对应时间戳的 `TopicCitation`——用户点击节点上的出处徽标，即可在右下角小窗精准跳到视频第 `12:34` 处回看原话。

### 4.6 V2 演进预留（按需决策，V1 不提前引入）

只有在 V1 上线后验证「边看视频边打点做笔记」成为高频刚需时，再评估 V2：
- 引入 YouTube IFrame Player API（需评估放宽 `script-src` 至 `https://www.youtube.com` 的安全影响）；
- 在小窗增加 **「+ 记当前时间点（如 14:22）到选中节点 / 新建子节点」** 快捷按钮；
- 若上游多模型网关的 Gemini 稳定支持原生 YouTube URL 理解，再考虑在首页创作框检测单条 YouTube 链接时开放“AI 尝试理解该视频（失败自动引导粘贴字幕）”的可选入口。

---

## 5. 分阶段实施路线图（PR 切片）

建议拆分为 **3 个独立、可独立验收的小 PR** 顺序落地，严控单次改动半径：

| 阶段 | 建议分支 | 核心交付 | 主要改动文件 |
| --- | --- | --- | --- |
| **Phase 1：YouTube 前端悬浮小窗 V1** | `feat/youtube-floating-player` | URL 白名单解析器、外层可拖拽/缩放/折叠小窗、`TopicCard` & `EvidenceDrawer` 触发、`_headers` CSP/Referrer 调整、`MindmapEditorProps.enableVideoPreview` | `packages/editor/src/chrome/youtube-utils.ts`<br>`packages/editor/src/chrome/FloatingYouTubePlayer.tsx`<br>`packages/editor/src/MindmapEditor.tsx`<br>`packages/editor/src/canvas/TopicCard.tsx`<br>`packages/editor/src/chrome/EvidenceDrawer.tsx`<br>`apps/web/public/_headers` |
| **Phase 2：字幕时间戳解析与溯源闭环** | `feat/video-transcript-citations` | 首页创作框识别 YouTube 粘贴字幕与 `.srt`/`.vtt`、自动关联视频 `?t=` 链接并写入 `sourcePassages`、扩展 `TopicCitation.sourceKind`（含 `"video"` / `"office"`） | `packages/core/src/model/document.ts`<br>`packages/core/src/model/schema.ts`<br>`packages/ai/src/intent.ts`<br>`apps/web/src/home-composer.ts`<br>`apps/web/worker/ai.ts` |
| **Phase 3：纯前端 Office 文档解析 + 私有文档分流** | `feat/office-client-import` | 抽出共享 `zip-xml.ts`、实现 `.docx`/`.pptx`/`.xlsx` 纯前端解析器与诊断报告、首页与 `ImportModal` 双模式入口（直导结构 / AI 提炼）、Worker `user_sources_only` 跳过公网搜索护栏 | `packages/core/src/io/zip-xml.ts`<br>`packages/core/src/io/office.ts`<br>`packages/core/src/io/xmind.ts`（复用工具）<br>`packages/editor/src/chrome/ImportModal.tsx`<br>`apps/web/src/file-import.ts`<br>`apps/web/src/WorkspaceApp.tsx`<br>`apps/web/worker/ai.ts` |

> [!TIP]
> **为什么先做 Phase 1（YouTube 小窗），再做 Phase 2/3？**
> Phase 1 改动面最小、不涉及文档模型与 Worker 逻辑，能最快交付肉眼可见的差异化体验，并提前在真实浏览器中验证 `_headers` 的 CSP 与 `Referrer-Policy` 配置；随后 Phase 2 把字幕时间戳接到小窗形成闭环，Phase 3 集中攻坚 OOXML 边界用例与私有文档搜网分流。

---

## 6. 测试、安全与质量验收清单

每个阶段合入前均需满足仓库既有门禁（`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`，触及 `packages/` 时加跑 `pnpm run build:ci` 与 `pnpm run test:packages`），并覆盖以下专项验收项：

### 6.1 Office 解析专项验收
- **格式样例库（Vitest 单测）**：
  - `.docx`：多级中英文标题、无标题纯段落、嵌套表格、XML 特殊实体与 emoji；
  - `.pptx`：乱序 slide XML（验证严格按 `presentation.xml` 顺序读取）、含演讲者备注、空白/纯图页警告；
  - `.xlsx`：含 `sharedStrings` + 内联字符串 + 数值公式缓存值、多 Sheet 转换、超 150 行截断提示；
- **安全与畸形文件防护**：
  - 构造高压缩比 ZIP 炸弹、超 512 条目、超 24 MiB 文件、路径穿越条目、含 `<!ENTITY` 的 XML、旧版二进制 `.doc`/加密文档（OLE2 头），全部安全拒绝且不导致标签页 OOM；
- **私有资料搜网分流（Worker 单测）**：
  - 验证 `sourcePassages` + `user_sources_only` 模式下不触发外部 `web_search`；普通提问在 `PRO_WEB_SEARCH_REQUIRED=true` 下依然严格强制搜索。

### 6.2 YouTube 悬浮小窗与字幕专项验收
- **URL 白名单单测**：覆盖 6 类合法 YouTube URL、`t=1h2m3s`/`t=95`/`start=30` 解析，以及恶意 URL（`javascript:`、伪造子域 `youtube.com.evil.com`、非法 videoId、负数/超大时间戳）全部拒绝；
- **真实浏览器交互验收（Chromium + WebKit）**：
  - 点击带 YouTube 链接的节点或 `EvidenceDrawer` 引用后，小窗正常加载 `youtube-nocookie.com/embed/...` 且无 CSP 报错、无 Error 153；
  - 拖拽小窗经过 iframe 区域不卡死，画布缩放/平移/切换 Sheet 时小窗不卸载；
  - 连续点击不同时间戳节点（如 `01:15` → `05:40`）原地更新播放起点且保持小窗当前位置；
  - 验证导出 SVG / PNG / PDF / PPTX 与 `.loomind.json` 备份不受悬浮小窗影响，且 `ReadOnlyMap` 只读页同样可正常触发小窗；
  - 验证 SDK 消费者设置 `enableVideoPreview={false}` 时不渲染播放器、退回外链。

---

## 7. 风险与权衡总结

| 风险点 | 影响 | 缓解策略 |
| --- | --- | --- |
| **Office 复杂排版（批注/文本框/合并单元格/宏）保真不足** | 极复杂文档结构抽取可能偏平或遗漏非正文框 | 通过诊断预检卡透明告知覆盖范围与警告，引导用户切换「AI 提炼重组」兜底；明确不承诺像素级文档还原 |
| **YouTube 部分版权视频禁止第三方嵌入 / 地区网络受限** | 小窗内显示播放器不可用提示 | 标题栏常驻「在 YouTube 打开 ↗」按钮，不阻断原外链能力 |
| **调整全局 `Referrer-Policy` 对隐私链接的潜在影响** | 若采用 `strict-origin-when-cross-origin`，跨域仅发 Origin（不含路径与 token） | 严格禁止使用 `unsafe-url` 或 `no-referrer-when-downgrade`；所有私密 token 均在路径/Header 中而非 Origin，发布前在 `apps/web/test/` 补充响应头断言测试 |
| **长 Office 文档超出 128 KiB 请求体或 24 段预算** | 超长百页文档无法一次全量喂给 AI | 客户端按章节权重均匀采样 24 段精炼 `sourcePassages`（每段 ≤ 800 字）并在预检卡明示采样覆盖率，不无声截断 |
