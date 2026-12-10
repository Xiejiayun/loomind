# 多模型编排 + 零云费强制联网搜图配置指南

本指南面向在 **Cloudflare Free + 多模型网关（GPT + Grok + Gemini）** 上部署 Loomind Pro AI 的场景——**零 Azure 资源、零 Tavily 密钥、零固定月租**。

---

## 一、三模型分工矩阵（方案 A：极致质量 + 强制图文检索）

| 角色 | 推荐模型 | 能力与职责 | 所需环境变量 |
|---|---|---|---|
| **旗舰建图 + 权威网页主搜** | **`gpt-6.2-sol`** | ① 主导图流式生成与局部混排<br>② 每轮强制 `/responses` + `web_search_preview` (`tool_choice: "required"`) 检索官方/权威来源 | `PRO_LLM_BASE_URL`<br>`PRO_LLM_API_KEY`<br>`PRO_LLM_MODEL=gpt-6.2-sol`<br>`PRO_WEB_SEARCH_REQUIRED=true` |
| **渐进式搜图 + X 实时动态 + 多模型思辨** | **`grok-4.7`** | ① 与 GPT 主搜索并行启动 `web_search` (`enable_image_search: true`) 搜图；默认渐进增强模式，GPT 主搜索完成后立刻流式铺出导图骨干与内容，Grok 验证通过的 HTTPS 真图到位后原地增量补图（超时或异常则自动跳过配图、不阻塞主图）；需要严格阻断可设 `PRO_IMAGE_SEARCH_REQUIRED=true`<br>② 深度检索 / `deepDive` / `critique` / `diverge` 自动开启 `x_search` 抓取 X 帖子与 `x.com` 引用<br>③ 驱动 **多模型思辨（Council）**、Red Team 质检与跨界反共识 | `PRO_CRITIC_MODEL=grok-4.7`<br>`PRO_CRITIC_BASE_URL`（独立网关时填）<br>`PRO_CRITIC_API_KEY`（独立网关时填）<br>`PRO_IMAGE_SEARCH_REQUIRED=false`（默认渐进非阻塞） |
| **极速意图路由 & 拆词** | **`gemini-4-neon`** | Stage 1 极速 `/chat/completions` 意图分类（目标原型、推荐结构、多视角检索词规划） | `PRO_ROUTER_MODEL=gemini-4-neon`<br>`PRO_ROUTER_BASE_URL`（独立网关时填）<br>`PRO_ROUTER_API_KEY`（独立网关时填） |

> [!TIP]
> 若你的主搜索需要改由独立模型/网关（例如让 Grok 接管主网页搜索、再由 Gemini 生成导图），只需额外配置 `PRO_SEARCH_MODEL`、`PRO_SEARCH_BASE_URL`、`PRO_SEARCH_API_KEY` 和 `PRO_SEARCH_TOOL=web_search`。

---

## 二、Cloudflare Worker Secret 配置命令

在 `apps/web` 目录执行：

```bash
# 1. 主模型与主网页搜索（GPT）
npx wrangler secret put PRO_LLM_BASE_URL
npx wrangler secret put PRO_LLM_API_KEY
# PRO_LLM_MODEL 和 PRO_WEB_SEARCH_REQUIRED=true 已在 wrangler.jsonc 中默认声明

# 2. 极速意图路由（Gemini）
npx wrangler secret put PRO_ROUTER_MODEL        # 例: gemini-4-neon
npx wrangler secret put PRO_ROUTER_BASE_URL     # Gemini 网关与 GPT 不同时填写
npx wrangler secret put PRO_ROUTER_API_KEY      # Gemini 密钥与 GPT 不同时填写

# 3. 挑战者、强制搜图与 X 实时搜索（Grok）
npx wrangler secret put PRO_CRITIC_MODEL        # 例: grok-4.7
npx wrangler secret put PRO_CRITIC_BASE_URL     # Grok 网关与 GPT 不同时填写
npx wrangler secret put PRO_CRITIC_API_KEY      # Grok 密钥与 GPT 不同时填写
```

本地开发只需将这些变量写入 `apps/web/.dev.vars`（参考 `apps/web/.dev.vars.example`），然后运行：

```bash
pnpm --filter @mindmap/web run dev:pro
```

---

## 三、安全与质量护栏

1. **主搜索强保障 + 搜图渐进增强**：每轮真实 Pro 请求必须收到主搜索已完成的 `web_search_call`（GPT 要求 `action.type === "search"`），否则立即停止生成并退回本次预扣的 AI 额度；配置 Grok 时默认并行非阻塞搜图，主搜索一完成便流式铺出导图，搜图到位后增量原地补图（若设置 `PRO_IMAGE_SEARCH_REQUIRED=true` 则切换为生成前严格阻断）。
2. **图片防伪造与 SSRF 护栏**：仅允许服务端从 Grok 工具响应中解析出的公网 `https://` 图片直链进入候选池；Stage 3 质量门禁和流式指令层会剥离模型自行编造的任何图片 URL，前端渲染统一带 `referrerPolicy="no-referrer"` 与断图静默降级。
3. **跨图个人知识库（零外部依赖）**：全程使用 Cloudflare D1 外置内容 Trigram FTS5 + `bm25(title×10, body×1)` 相关性排序，零额外向量服务费用。
