# Loomind Pitch 4.0 差异化升级规划方案（2026-12-17）

> **定位声明：** 本文是产品与技术架构升级规划提案，不是已上线功能说明。所有实施阶段均严格遵守现有 `30 页 / 128 KiB` 持久化契约、CRDT 身份稳定性、打开/预览零写盘原则及公开分享裁剪安全边界。

---

## 一、现状诊断：为什么当前 Pitch「扎实但缺少记忆点」？

经过 Pitch v2 与近期 Step 1–9 的工程化打磨，Loomind Pitch 已经具备了极高的**工程底盘上限**：
- **底层模型严谨**：支持 13 种版式原型（Archetypes）、9 种结构化内容块（Blocks）、6 套独立视觉主题、离线 0ms 智能编译（`compileSmartPitchDeck`）与 AI 大纲/流式逐页合成。
- **证据链诚实度领先**：内置 `source | synthesis | placeholder` 认识论标签、引文原文连续片段校验、图表候选元组（类别/序列/单位/数值）强关联核验，以及 Browser HTML 与原生 PowerPoint（OOXML）共享几何排版引擎。
- **双向流转雏形**：支持源码级抽屉编辑（`PitchSourceEditor`）、过期哈希检测（`computeDeckSlideStaleness`）以及指标/风险/引文向导图的提案式回写（`buildSlideWriteBackProposals`）。

但站在**用户感知与竞品对比**（对比 Gamma / Tome 等 AI 生成工具，以及 XMind Pitch / Miro Presentation 等画布演示工具）的视角，当前 Pitch 仍存在四个核心短板，导致用户感觉「只是把导图排成了规整的静态卡片，缺乏非用不可的特色」：

| 痛点维度 | 现状表现 | 用户感知痛点 |
| --- | --- | --- |
| **1. 演示形态静态化，丢失导图空间灵魂** | 点击播放后变成传统 16:9 静态切页；`subtree-spotlight` 仅渲染静态裁剪 SVG，无法在演讲中展开或下钻。 | 「导图转成 PPT 后就死了」——听众追问某个分支细节时，汇报者只能退出全屏回画布找节点。 |
| **2. 特色能力藏得太深，现场交互感弱** | 认识论溯源（`sourceRefs`）在播放态基本隐形，只能打开只读源码面板查全文；被问到「这个数字怎么来的」缺少一秒亮出证据的交互。 | 最核心的「防幻觉、强溯源」护城河只体现在后台校验和警告条里，没有变成演讲台上的高光武器。 |
| **3. 演前排练与双屏控场能力单薄** | 播放台仅有右侧/底部折叠备注栏、单向正计时器、G 键网格和 B 键黑屏；不支持独立演讲者副屏，也缺少单页超时预警与互动彩排。 | 真正在会议室投屏（扩展桌面）时，备注栏会露在观众大屏上，无法作为主力路演工具替代 Keynote/PPT。 |
| **4. 演中决议断层与外部传播门槛高** | 公开链接默认打开思维导图画布，缺少直达 Pitch 精简阅读页（Deck Link）的叙事入口；会中讨论出的结论也无法在播放态顺滑沉淀回导图。 | 发给高管或客户的链接对方还要自己点进 Pitch；开完评审会还得重新整理会议纪要回填导图。 |

---

## 二、核心升级主张：不做「低配版 Gamma」，做「有据可查的活态空间路演舱」

Loomind Pitch 的核心壁垒不在于花哨的装饰性插画，而在于**「导图与演示同源共生 + 主张与证据零距离穿透 + 讨论即决议闭环」**。建议围绕 **五大差异化特色支柱（5 Signature Pillars）** 展开升级：

```mermaid
flowchart LR
    Map["思维导图原件<br/>(结构 · 证据 · 数据)"] <-->|"局部增量同步 / 决议回写"| Deck["Pitch 4.0 活态演示稿<br/>(30页 / 128KiB 契约不变)"]
    Deck --> P1["支柱 1：活态导图透视镜<br/>(Live Mindmap Lens)"]
    Deck --> P2["支柱 2：一秒证据聚光灯<br/>(Instant Proof Spotlight)"]
    Deck --> P3["支柱 3：双屏控场与红蓝军彩排<br/>(Dual-Screen & Red-Team)"]
    Deck --> P4["支柱 4：会中决议捕捉与增量同步<br/>(Live Decision Capture)"]
    Deck --> P5["支柱 5：一键叙事简报分享页<br/>(Shareable Deck Mode)"]
```

---

### 支柱 1：活态导图透视镜（Live Mindmap Lens & Progressive Reveal）
**解决痛点**：打破「静态切页」与「空间全局感」的对立，让思维导图的结构优势在演讲台上真正活起来。

1. **交互式局部导图下钻（Interactive Subtree Spotlight）**
   - 在 `Present` 模式下，针对 `subtree-spotlight` 页及任意绑定了 `sourceTopicIds` 的卡片/列表项，提供快捷键（如 `M` 或点击右上角「脉络透视」按钮）唤出**画中画活态导图浮层（Live Map Drawer）**。
   - 支持现场点击展开/折叠深层子节点（基于内存临时视图态，绝不污染持久化的导图折叠状态），回答完听众的细节追问后按 `Esc` 无缝回到当前幻灯片节奏。
2. **章节脉络地图导航（Spatial Breadcrumb & Chapter Minimap）**
   - 在演示页眉或 `G` 键总览视图中，可选开启「导图空间映射」模式：高亮当前幻灯片对应整张思维导图的哪一个一级主干分支，让听众在 20 页汇报中始终清楚「现在讲到了全局版图的哪一块」。
3. **分步渐进揭示（Step-by-Step Progressive Build）**
   - 支持在 `Present` 模式下开启「分步聚焦（Focus Reveal）」：列表项（`bullets`）、时间轴节点（`timeline`）、对比表行（`table`）和网格卡片（`cards`）可按方向键逐步高亮当前讲述项、柔和压暗其余项（严格遵循 `prefers-reduced-motion` 无障碍降级），无需繁琐配置 PPT 动画即可获得顶级发布会级的视线引导。

---

### 支柱 2：一秒证据聚光灯（Instant Proof Spotlight）
**解决痛点**：把 Loomind 独有的 `GroundedText` 与 `TopicCitation` 底层能力，外化为演讲现场最具说服力的「信任武器」。

1. **悬停/点击证据溯源卡（1-Click Evidence X-Ray）**
   - 在 `Present` 与只读审阅模式下，开启「证据聚光灯（快捷键 `E`）」后，页面上带有 `sourceRefs` 或角标 `[1]` 的核心指标、图表数据与引文呈现微光可点状态。
   - 点击任意关键数字或论断，舞台侧边即刻滑出**原文证据卡**：高亮展示导图原节点的上下文备注、外部 PDF/网页引文的精确页码定位（`locator`）及连续原文摘录（`quote`），现场一秒回应「这个 42% 的转化率样本量是多少、出自哪份访谈」。
2. **「假设 vs 实证」视觉透镜切换（Epistemic Reality Lens）**
   - 在评审会议（尤其是 `decision_review` 场景）中，支持一键切换全页认识论透镜：将**已核实事实（Source）**、**团队推论（Synthesis）**与**待验证缺口（Placeholder）**在舞台上清晰分层着色。让会议室讨论瞬间聚焦在「哪些是不用争论的事实，哪些是我们今天要拍板承担风险的假设」。

---

### 支柱 3：专业双屏演讲者舱与 AI 红蓝军彩排（Dual-Screen Console & Red-Team Rehearsal）
**解决痛点**：补齐严肃路演场景的控场刚需，并用 AI 把静态 `qaBrief` 升级为演前实战陪练。

1. **零服务端开销的双窗口演讲者控制台（Popup Dual-Screen Presenter View）**
   - 利用同源 `BroadcastChannel`（辅以窗口引用受控同步），在 `Present` 模式提供「弹出独立演讲者副屏」按钮：
     - **投影大屏窗口**：100% 纯净展示 16:9 幻灯片舞台（及讲者主动触发的聚光灯/激光笔轨迹），绝不泄露私密讲稿或计时器。
     - **讲者笔记本副屏**：展示当前页提词器（支持字号缩放）、下一页预览、**单页预算倒计时配速条**（对比 `speakerNotes.estimatedSeconds` 与实际停留时长，超时温和变色提醒）、Q&A 速查卡（自动置顶与当前 `slideId` 关联的刁钻提问）。
2. **演前 AI 压力测试与计时彩排（AI Red-Team Sparring & Pacing Check）**
   - 基于现有的 `qaBrief` 与 `red_team_slide` 协议，在 Studio/Present 增加「演前彩排（Rehearsal）」模式：
     - 记录每页实际练习耗时，生成整套稿件的**节奏热力图**（例如提示「前 3 页背景铺垫占用了 65% 时间，核心方案页仅剩 2 分钟」）。
     - 按设定听众画像（如挑剔的 CFO、关注安全合规的架构师、早期投资人）在每页结束后主动抛出 1 个尖锐追问，协助汇报者检验证据盲区并一键将补充回答沉淀进 `qaBrief` 或备注。

---

### 支柱 4：会中决议捕捉与单页增量同步（Live Decision Capture & Surgical Sync）
**解决痛点**：打通「演示前导图变更难同步」与「演示后会议结论难落盘」的双向高频断点。

1. **过期页面的单页手术刀式同步（Surgical Stale-Slide Diff & Refresh）**
   - 当前已有 `computeDeckSlideStaleness` 能精准检测导图节点变更，但用户重做整套 Deck 代价过高且怕冲掉手工润色。
   - 升级体验：当检测到某页关联的分支新增了子节点或修改了指标属性时，在 Studio 顶部过期横幅点击「增量同步本页」，直接调用已预留的 `refresh_from_mindmap` 单页操作并进入现有的 **Before / After 提案对比视图**——保留用户确认过的版式与口播框架，仅精准合并新增的导图事实。
2. **会中即时决议印章与待办落盘（In-Presentation Decision Stamp）**
   - 在 `Present` 模式（仅限拥有编辑权限的汇报者）提供轻量的快捷记录条（快捷键 `D`）：当团队对当前方案页达成一致、搁置争议或指派下一步验证任务时，可当场记下一行 `[已拍板] / [待验证] / [Action @负责人]` 暂存标记。
   - 退出全屏返回 Studio 时，自动汇总本次路演产生的全部会议标记，复用现有的 `buildSlideWriteBackProposals` 原子审阅弹窗，经汇报者勾选确认后一键回写为导图对应分支下的任务节点或决策标注。

---

### 支柱 5：高质感视觉动效与直达简报分享（Signature Polish & Deck Share Mode）
**解决痛点**：提升第一眼「高级感」，并让 Pitch 成为无需装软件即可在微信/飞书/Slack 传播的阅读载体。

1. **直达演示模式的公开分享视图（Public Deck-First View）**
   - 在不改变服务端公开链接权限与裁剪模型（[apps/web/worker/public-links.ts](../apps/web/worker/public-links.ts) 严格剥离私密备注、未授权引文、任务负责人与跨图链接）的前提下，允许已包含有效 `pitchDeck` 的公开链接支持 `?view=pitch`（或在分享面板勾选「默认以演示简报打开」）。
   - 外部访客点开链接即进入精美的可翻页简报阅读器（桌面端宽屏舞台 + 移动端自适应卡片阅读流），同时若导图公开可见，右上角提供「切换查看完整思维导图」入口，实现**「对外发一页纸简报，点开可看整棵逻辑树」**的病毒式传播体验。
2. **克制的编辑级转场与聚光激光笔（Editorial Motion & Stage Pointer）**
   - 为章节过渡（`section-divider`）与核心结论页引入克制的物理微动效（细微的层叠推进与数字跳动，严格尊重 `prefers-reduced-motion` 并确保 E2E 帧稳定性）。
   - 在 `Present` 模式内置轻量级键盘/鼠标「区域聚光灯（Spotlight Dimmer）」与虚拟激光笔，方便远程屏幕共享（Zoom / 腾讯会议 / 飞书会议）时精准引导听众视线。

---

## 三、架构约束与安全兼容守卫（Architecture Invariants）

所有上述升级均在现有架构内平滑演进，**不破坏任何已验证的生产约束**：

1. **零膨胀持久化契约**：
   - 严格保持 `PITCH_DECK_MAX_SLIDES = 30` 与 `PITCH_DECK_MAX_JSON_BYTES = 131_072`（128 KiB）。
   - 分步揭示状态、双屏同步频道、激光笔坐标、活态导图临时展开态、彩排计时记录均属于**纯运行时瞬态（Ephemeral UI State）**，绝不写入 `PitchDeckV2` JSON 或 Loro 快照。
   - 打开、翻页、双屏投屏、下钻查看导图、点击证据聚光灯均保持 **100% 零文档变更（Zero-Mutation on Open/Present）**。
2. **公开分享隐私红线**：
   - 直达简报分享页（`?view=pitch`）完全复用 `ReadOnlyMap` 与 `public-links.ts` 已有的服务端裁剪快照：当 `hideNotes = true` 或 `citations = "none" | "metadata"` 时，私密口播稿、未公开引文摘录在服务端出口即已物理剔除，绝不依赖前端隐藏按钮来做权限隔离。
3. **跨端交付诚实一致**：
   - 网页舞台与 PPTX 导出继续共用 `@loomind/core` 的 `computeSlideLayout` 几何引擎；任何交互式特性（如活态子树下钻、证据聚光灯）在导出静态 `.pptx` 时，均诚实回退为高分辨率矢量嵌入图与规范脚注说明，不丢失核心业务语义。

---

## 四、分阶段实施路线图与验收口径（Phased Rollout Plan）

遵循小步快跑、每阶段独立 PR 与可量化验收的工程准则，建议按 **3 个递进里程碑** 落地：

| 阶段 | 核心交付模块 | 涉及包范围 | 关键验收指标 |
| --- | --- | --- | --- |
| **Phase 1：演讲台杀手锏**<br/>*（纯前端零协议变更，最快出彩）* | • **一秒证据聚光灯**（`E` 键 / 角标点击唤出原文溯源卡）<br/>• **活态导图透视镜**（`Present` 态画中画导图下钻与空间面包屑）<br/>• **分步渐进揭示**（列表/卡片/时间轴逐项聚焦与无障碍降级） | `@loomind/core`<br/>`@loomind/editor` | • 打开/演示全程零持久化写盘；<br/>• 320px/390px/1280px 双引擎（Chromium/WebKit）焦点隔离与键盘无障碍全绿；<br/>• 30 页大型夹具冷启动首帧渲染耗时不退化。 |
| **Phase 2：双屏路演舱与双向闭环**<br/>*（打通真实会议全流程）* | • **`BroadcastChannel` 双窗口演讲者副屏**（含单页配速预警）<br/>• **会中决议捕捉印章**（`Present` 态速记 → 退出后原子回写导图）<br/>• **单页增量同步 UI**（接通 `refresh_from_mindmap` + Before/After 审阅） | `@loomind/ai`<br/>`@loomind/editor` | • 主副屏翻页/黑屏/计时同步延迟 < 50ms，副屏关闭自动安全降级；<br/>• 会中决议回写严格走 `AiProposalItem` 勾选确认并支持单步 `Undo`；<br/>• 单页增量同步保留既有人工编辑的标题与口播备注。 |
| **Phase 3：对外简报分享与 AI 彩排**<br/>*（放大外部传播与 AI 溢价）* | • **公开链接 `?view=pitch` 简报阅读模式**（导图/简报双视图无缝切换）<br/>• **AI 红蓝军互动彩排与时间分配诊断** | `@loomind/ai`<br/>`@loomind/editor`<br/>`apps/web` | • 公开分享裁剪测试（`hideNotes` / `citations` / 密码保护 30s 轮询退避）100% 保持严密；<br/>• AI 彩排流式中断（Stop）与配额退还符合 `AI_STREAM_LIMITS` 规范；<br/>• 外部独立 SDK 包消费验证（`pnpm test:packages`）全量通过。 |

---

## 五、优先级建议：如果下周先做一个版本，先上哪三件事？

如果希望用最小的开发周期立刻让用户感受到**「这绝不是普通的导图转 PPT」**，建议首期直接聚焦 **Phase 1 组合拳**：
1. **Present 态「一秒证据聚光灯」**：把已经辛苦做完的底层 Grounding 数据变成台前最酷的交互名片；
2. **Present 态「活态导图画中画下钻」**：彻底发挥 Loomind 作为思维导图原生产品的空间优势；
3. **分步渐进聚焦 + 单页超时配速提示**：零学习成本把静态幻灯片升级为有节奏感的现场路演体验。
