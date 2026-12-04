# Loomind 产品战略与三阶段架构蓝图（2026-12-04）

基线提交：`1fefd61`（`origin/main`，已包含 Atelier 空间玻璃 UI、细粒度 Loro CRDT、RBush 裁剪、PDF/SVG 保真修复）

目标：跳出“静态画图软件”的同质化追赶，将 Loomind 打造为 **AI 时代的可验证空间思维操作系统（The Cursor + Figma for Structured Thinking）**，在结构化思考、证据溯源、人机协同与交付闭环四个维度对 Xmind、NotebookLM 等现有产品实现代差级超越。

---

## 1. 战略破局：为什么不与 Xmind 拼静态画图

2026 年的思维导图市场已被三类产品割裂，中间存在显著的价值真空：

| 类别 | 代表产品 | 优势 | 结构性短板 |
| --- | --- | --- | --- |
| 传统专业导图 | Xmind、MindNode | 键鼠编辑手感、布局成熟、桌面客户端稳定 | 画完即死的封闭文件；节点与资料断链、AI 修改黑盒不可验真；协作与团队席位成本高；无法被外部 AI Agent 双向读写 |
| AI 研究工具 | NotebookLM、ChatGPT/Claude | 长材料综合、自动附出处 | 导图视图只读不可精修；缺少多结构混排与高质交付；聊天流沦为万字线性 Markdown |
| 自由白板/知识库 | Miro、Heptabase | 空间自由、卡片互联 | 缺乏极速键盘大纲录入与强结构自动排版；难以直接产出专业汇报交付物 |

**核心定位**：
- **Xmind** = 静态画图工具（画完即死的文件）
- **NotebookLM** = 只读资料摘要（能看不能改的视图）
- **Loomind** = **有据可查、人机共写、多态编译的「活的思维图谱」**

---

## 2. 既有架构护城河（源于当前代码底座）

1. **无头强类型命令代数 + 细粒度 Movable-Tree CRDT**
   - `packages/core/src/model/schema.ts`（Zod 严格模型）+ `packages/core/src/store/commands.ts`（原子命令集）+ `packages/core/src/store/loro-adapter.ts`（字段级 `f:<key>` / 实体级 `LoroMap` / 600ms Undo 合并）。
   - 人类键鼠、协作者、站内 AI、外部 MCP Agent 共享同一套无冲突、可撤销、可 Diff 的写入通道。
2. **Web-First 边缘架构 + 独立三包 SDK**
   - `@loomind/core`、`@loomind/ai`、`@loomind/editor` 可独立打包与嵌入（见 `docs/PACKAGES.md`）。
   - 兼得 Figma 式零安装 URL 传播与 Excalidraw/TipTap 式开发者生态嵌入，这是封闭桌面软件商业模式难以跟进的双重飞轮。
3. **单画布 9 种分析结构多态混排**
   - 树拓扑与布局算法解耦（`packages/core/src/layout/structures/`），支持同一画布内混合使用思维导图、逻辑图、组织架构、括号图、缩进列表、时间轴、鱼骨图、树表与矩阵。

---

## 3. 四大杀手级产品支柱

### 支柱一：画布空间 Diff（Spatial Diff — Cursor 级人机共写体验）
- AI 生成的增量修改不再黑盒直接落盘，而是作为可审查的提案层（`AiProposal`）渲染在画布上：
  - 新增节点/分支以绿色半透明幽灵节点 + 虚线连接预览；
  - 修改项以琥珀色高亮徽标展示变更前后对比；
  - 支持在画布上或 AI 侧栏按分支逐条 **采纳（Accept）/ 拒绝（Reject）**，也支持一键 **全部采纳 / 全部拒绝**，采纳动作合并入单步撤销栈。

### 支柱二：有据可查的证据图谱（Evidence-Grounded Thinking + Red Team 质检）
- 将节点级 `provenance` 升格为一等数据字段（`origin: "source" | "ai" | "human"` + `citations: TopicCitation[]`），保留 PDF 页码、网页段落、文本行号、原文引文与 URL，且不污染默认备注正文与 PPTX 输出。
- 画布节点渲染可点击出处徽标，点击滑出**证据溯源抽屉**查看原文片段与来源属性。
- 工作区素材创建提供双模式：**保留原文建图**（向后兼容）与 **依据材料 AI 归纳（带溯源）**。
- 内置 **Red Team 反向质检**（`intent: "critique"`），自动审查导图中的无依据断言、材料矛盾与遗漏视角，并输出可采纳/拒绝的质检提案。

### 支柱三：MCP 双向 Agent 协议 + 跨图复利知识网
- **开放 Agent 接入**：提供个人 SHA-256 哈希 API Token 与 `/api/v1/maps/*` 外部命令/评审接口，并提供标准 stdio MCP Server（支持远端 API 与本地 `.loomind.json` 双模式），让 Claude Code / GitHub Copilot / Cursor 等 Agent 直接创建、增量修改导图，并读取人类拖拽结果与节点评审意见。
- **跨图全文检索与双链**：通过 D1 FTS5（严格按 `mapAccessSql()` 权限隔离）索引所有导图节点标题、备注、标签与出处，支持 Command K 毫秒级跨图跳节点；新增 `href.kind = "mapTopic"` 跨图节点引用与反链查询；支持 AI 对话注入工作区历史知识上下文。
- **长期数据信任底线**：软删除回收站 + 恢复为副本、命名里程碑（不受 20 自动版本淘汰影响）+ 节点级结构 Diff、导出前保真契约报告、内容寻址外置媒体存储（兼容 Cloudflare R2 绑定，默认无缝落地 D1 分块存储以立即打破 4 MiB 文档限制）。

### 支柱四：一图多态编译交付 + 实时团队闭环
- **导演版 Pitch 2.0**：`MindmapSheet.pitchPlan` 持久化独立叙事大纲（重排、隐藏、选取深层节点、演讲备注），修复 PPTX 文本溢出与图片等比排布。
- **多格式文稿编译**：一键将导图编译为结构化 PRD、决策备忘录或会议纪要（自动保留证据引用）。
- **交互式 Web 简报发布页**：公开链接支持到期时间、服务端密码验证、隐藏备注、固定版本；阅读页支持 **导图 / 大纲 / 简报** 三视角切换与证据抽屉。
- **团队协同与迁移收口**：Follow-Me 演讲跟随 + 视口感知 + 清晰同步状态；评论未读角标、未解决筛选与 `@提及`；XMind 迁移诊断报告 + 旧版 `content.xml` 兼容回退；面向 Pro/Team 商业化的账户权益与用量面板（基础编辑与无水印导出永久免费）。

---

## 4. 生产与工程约束（不可违背红线）

1. **零破坏生产部署**：`deploy-production.yml` 在每次合入 `main` 后自动执行 `wrangler deploy` 与远端 D1 迁移。禁止在 `apps/web/wrangler.jsonc` 中添加尚未在生产 Cloudflare 账号预创建的 R2 / Durable Objects 强绑定；所有新存储与协作增强必须通过向后兼容的 D1 迁移运行，并以可选环境绑定（如 `env.MEDIA_BUCKET?: R2Bucket`）预留扩展接口。
2. **SDK 发布契约兼容**：保持 `packages/core`、`packages/ai`、`packages/editor` 的 `build` / `prepack` 契约与 `scripts/build-ci.mjs`、`scripts/npm-release.mjs`、`scripts/test-packages.mjs` 全绿通过。
3. **向后兼容**：新增文档模型字段（`provenance`、`mapTopic`、`pitchPlan`）全部为可选字段；历史 Loro v1/v2 快照与 `.loomind.json` 备份保持完整可读；现有单测与 Playwright E2E 零回归。

---

## 5. 三阶段实施路线图与 PR 切片

| 阶段 | PR 切片 | 分支名 | 核心交付 |
| --- | --- | --- | --- |
| 蓝图 | PR-0 | `docs/strategy-architecture-blueprint` | 战略与三阶段架构蓝图沉淀 |
| 第一阶段：差异化破局 + 信任底线 | PR-1 | `feat/canvas-spatial-diff` | 画布 Spatial Diff 提案层（Ghost 预览 + 按分支 Accept/Reject + 撤销合并） |
| 第一阶段 | PR-2 | `feat/evidence-provenance-redteam` | 节点级 `provenance` 溯源模型 + 原文抽屉 + 材料 AI 归纳模式 + Red Team 质检 |
| 第一阶段 | PR-3 | `feat/trash-milestones-fidelity` | 软删除回收站 + 命名里程碑 + 节点 Diff + 导出保真契约 + 公式矢量排版升级 |
| 第二阶段：生态飞轮 + 知识壁垒 | PR-4 | `feat/loomind-mcp-agent-bridge` | 个人 API Token + `/api/v1/maps/*` 外部接口 + MCP Server（远端/本地双模）+ 配置生成面板 |
| 第二阶段 | PR-5 | `feat/workspace-knowledge-graph` | D1 FTS5 权限隔离跨图检索 + `mapTopic` 跨图引用与反链 + Command K 跳节点 + AI 知识上下文 |
| 第二阶段 | PR-6 | `feat/media-external-storage` | 内容寻址外置媒体存储（D1 分块 + 可选 R2 适配器）+ 导出时无损回填 |
| 第三阶段：交付变现 + 团队闭环 | PR-7 | `feat/director-pitch-and-deliverables` | 导演版 Pitch 2.0 + PPTX 溢出/比例修复 + 文稿编译器 + Web 简报三视角 + 分享控制 |
| 第三阶段 | PR-8 | `feat/realtime-collab-reviews` | Follow-Me 演讲跟随 + 视口感知 + 同步状态指示 + 评论 `@提及`/未读/未解决筛选 |
| 第三阶段 | PR-9 | `feat/xmind-migration-and-plans` | XMind 迁移诊断报告 + XMind 8 `content.xml` 回退 + 账户权益与用量仪表盘 |

---

## 6. 战略定力（明确不做）

- 不在早期重做重型甘特图/项目管理，保持聚焦思考与决策交付；
- 不在早期分散研发人力铺开多端原生壳，坚持 Web-First + 本地优先离线体验；
- 不做泛白板稀释强结构引擎优势；
- 不以“导出水印”惩罚免费用户，以证据图谱、Agent 集成、跨图知识复利与团队交付实现商业变现。
