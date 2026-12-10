# Azure ($50/月额度) + 多模型协作 + Cloudflare Free 配置指南

本指南面向希望在 **零固定月租**（充分榨干 Cloudflare Free + Azure $50/月免费额度 + GitHub Copilot / OpenAI 兼容多模型网关）的前提下，把 Loomind 的**检索准确性、内容多样性与差异化产品力**拉满的部署者。

托管 Pro 默认启用 `PRO_WEB_SEARCH_REQUIRED=true`，每次生成前使用主 GPT 网关进行实时搜索。本指南的 Azure Bing、Tavily 与检索缓存适用于选择 `PRO_WEB_SEARCH_REQUIRED=false` 的按需检索部署。文档解析和 Embeddings 独立配置。

---

## 一、核心架构与成本预算（为什么不用 Azure AI Search）

- **不推荐创建 `Azure AI Search`**：其最低生产档（Basic）固定月费约 **$70+/月**，仅这一个资源就会直接爆掉 $50/月额度。
- **推荐的无固定月租组合（按量 + 免费档）**：

| 能力 | 推荐资源 | 预计月开销 | 解决什么痛点 |
|---|---|---|---|
| **高精度联网检索（主力/双源）** | Azure AI Foundry **Grounding with Bing Search**（+ 可选 Tavily 免费 1,000 次/月） | ~$10–$20（受 D1 24 小时缓存保护） | 多视角（官方规格 + 实战案例 + 反方踩坑）检索、低质站过滤、真实可点击 URL 引证 |
| **PDF / 图片 / Word 溯源解析** | **Azure Document Intelligence (F0 免费档)** | **$0**（每月 500 页免费，S0 按页计费） | 上传财报/论文/PRD 自动输出带 `p.3` 页码的 `sourcePassages`，画布直接点亮 `EvidenceDrawer` |
| **跨图语义知识库检索** | Azure OpenAI / Foundry **`text-embedding-3-small`** + Cloudflare **D1** | **<$1** | FTS5 BM25 相关性排序 + 向量余弦相似度 RRF 混合检索，生成新导图时自动关联历史笔记 |
| **多模型分工与思辨 (Council)** | 现有 OpenAI 兼容网关（如 GPT 6.2 / Gemini Neon / Grok 4.7） | **$0 额外云费** | 主模型建图、快模型路由 + 拆分多视角查询、挑战者模型（如 Grok）执行 Red Team / 跨界反共识与 Council 反方分支 |
| **持久化检索缓存** | Cloudflare **D1** (`ai_search_cache`) + Edge Cache | **$0**（Cloudflare Free） | 跨 Isolate / 跨地区 24 小时去重缓存，重复检索零消耗 Azure/Tavily 额度 |

---

## 二、Azure Portal 逐项开通步骤

> [!TIP]
> 强烈建议先在 Azure Portal 的 **Cost Management + Billing -> Budgets** 创建一条 **$40/月** 预算告警，防止意外超额。

### 1. 开通 Azure AI Foundry + Grounding with Bing Search
1. 在 Azure Portal 创建 **Azure AI Foundry** 项目（或使用现有 Azure OpenAI / Foundry 资源）。
2. 在 Foundry 项目中新建 **Grounding with Bing Search** 资源并绑定连接，记下：
   - Endpoint（如 `https://<your-resource>.openai.azure.com` 或完整 Responses endpoint）
   - API Key
   - 部署模型名（如 `gpt-4.1-mini`，仅用于触发 Bing Grounding 工具调用）
   - 可选 Connection ID（若使用 Foundry `bing_grounding` 工具格式）

### 2. 开通 Azure Document Intelligence（选 F0 免费档）
1. 在 Azure Portal 搜索 **Document Intelligence** -> **Create**。
2. 定价层选择 **Free F0**（每月 500 页免费）。
3. 创建后在 **Keys and Endpoint** 页面复制 `Endpoint`（如 `https://<name>.cognitiveservices.azure.com`）和 `Key 1`。

### 3. 部署 Embeddings 模型（用于跨图语义检索）
1. 在 Azure OpenAI / Azure AI Foundry 中部署 **`text-embedding-3-small`**。
2. 复制其 Embeddings Endpoint（例如 `https://<name>.openai.azure.com/openai/deployments/text-embedding-3-small/embeddings?api-version=2024-06-01`）与 API Key。

---

## 三、Cloudflare Worker Secret 配置命令

在执行生产迁移（确保已应用 `0029_deep_research_and_semantic_search.sql`）后，在 `apps/web` 目录按需写入以下可选环境变量（所有新变量均为**严格可选**，未配置时系统自动平滑降级）：

```bash
# 1. 多模型分工（主建图 + 快速路由 + 挑战者/反共识模型）
npx wrangler secret put PRO_LLM_MODEL          # 例: gpt-6.2-sol
npx wrangler secret put PRO_ROUTER_MODEL       # 例: gemini-neon（快速意图路由 + 多视角搜索词规划）
npx wrangler secret put PRO_CRITIC_MODEL       # 例: grok-4.7（驱动 Red Team / 跨界反共识 / Multi-Model Council）
# 若挑战者模型使用不同的网关或 Key，可额外配置（否则默认复用 PRO_LLM_BASE_URL / PRO_LLM_API_KEY）：
# npx wrangler secret put PRO_CRITIC_BASE_URL
# npx wrangler secret put PRO_CRITIC_API_KEY

# 2. Azure Grounding with Bing Search（高准确度联网检索）
npx wrangler secret put AZURE_BING_GROUNDING_ENDPOINT
npx wrangler secret put AZURE_BING_GROUNDING_API_KEY
npx wrangler secret put AZURE_BING_GROUNDING_MODEL
# 可选：
# npx wrangler secret put AZURE_BING_CONNECTION_ID
# npx wrangler secret put AZURE_BING_API_VERSION

# 3. 可选网页正文抽取 Reader（深度检索模式下读取 Top-2 高权网页清洁正文）
# npx wrangler secret put WEB_READER_BASE_URL   # 例: https://r.jina.ai
# npx wrangler secret put WEB_READER_API_KEY

# 4. Azure Document Intelligence（PDF / 图片 / Word 页码溯源解析）
npx wrangler secret put AZURE_DOC_INTEL_ENDPOINT
npx wrangler secret put AZURE_DOC_INTEL_API_KEY
# npx wrangler secret put AZURE_DOC_INTEL_MODEL # 默认 prebuilt-layout

# 5. Azure Embeddings（跨导图 BM25 + 语义向量混合检索）
npx wrangler secret put AZURE_EMBEDDING_ENDPOINT
npx wrangler secret put AZURE_EMBEDDING_API_KEY
# npx wrangler secret put AZURE_EMBEDDING_MODEL # 默认 text-embedding-3-small
```

---

## 四、落地后的产品特性一览

1. **深度检索（Deep Research）开关 + 节点「联网深挖」动作**
   - 自动将查询拆解为「官方规格/中英双语一手资料 + 实战基准案例 + 局限性与踩坑」3 个互补视角，支持 Azure Bing Grounding 与 Tavily 融合去重，并通过 Edge Cache + D1 `ai_search_cache` 缓存 24 小时。
2. **多模型思辨（Multi-Model Council）+ 节点「跨界反共识」动作**
   - 配置 `PRO_CRITIC_MODEL` 后，AI 面板自动点亮 **多模型思辨** 按钮；主模型生成完导图后，第二模型会自动注入一个带云朵外框与 `contradicts` 冲突连线的反方盲点分支；同时 `critique` 与 `diverge` 节点动作自动路由至挑战者模型。
3. **局部混排（Hybrid Canvas）+ 高多样性富节点生成**
   - AI 生成单张导图时可为不同一级分支分配独立局部结构（例如中心为思维导图，对比分支自动采用 `treeTable`，路线图分支采用 `timeline`，故障根因分支采用 `fishbone`），并主动补充 `note`、`properties`、`callout`、`markers` 与反方视角。
4. **文档页码溯源（`/api/ai/parse-document`）**
   - 在 AI 聊天框点击「导入文档溯源」，上传 PDF/图片/DOCX/Markdown 后直接提取带页码定位的 `sourcePassages`，生成节点可一键打开 `EvidenceDrawer` 查看原句出处。
5. **个人知识库 BM25 + 语义混合检索与跨图记忆**
   - Cmd+K 跨图搜索改用 FTS5 `bm25(title×10, body×1)` 相关性排序 + 可选 Azure Embeddings 向量 RRF 融合；生成新导图时自动召回用户自己历史导图中最相关的 3 条笔记作为背景上下文（严格隔离用户权限）。
