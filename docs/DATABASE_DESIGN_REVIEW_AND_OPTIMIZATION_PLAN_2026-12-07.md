# Loomind 数据库设计深度审查、100 倍性能与可靠性优化方案及 Schema 治理规范（2026-12-07）

- **审查基线**：`0ecde8a`（`origin/main`，已包含迁移 `0001`–`0026`、24 个活跃数据库对象、17 个含 SQL 的 Worker 模块与本地 IndexedDB v2 持久化层）
- **审查范围**：
  - Cloudflare D1 全部迁移脚本：[apps/web/migrations/](../apps/web/migrations/)（`0001_account_drafts.sql` 至 `0026_cleanup_media_and_voice.sql`）
  - 服务端数据访问层：[apps/web/worker/](../apps/web/worker/)（全部 17 个执行 SQL 的模块）与 [wrangler.jsonc](../apps/web/wrangler.jsonc)
  - 客户端本地持久化与协作轮询：[persistence.ts](../apps/web/src/persistence.ts)、[collab.ts](../apps/web/src/drafts/collab.ts)、[workspace.ts](../apps/web/src/drafts/workspace.ts)
  - 发布、观测与恢复文档：[DEPLOYMENT.md](./DEPLOYMENT.md)、[COLLAB_POLL_PERFORMANCE.md](./COLLAB_POLL_PERFORMANCE.md)、[RECOVERY_RUNBOOK.md](./RECOVERY_RUNBOOK.md)
- **核心目标**：
  1. 提出系统性的架构与数据库优化方案，在关键吞吐、延迟、I/O、容量与灾备维度实现 **≥ 100 倍** 的综合性能与可靠性跃升，同时遵守零破坏在线演进约束；
  2. 全面剖析当前 24 张表在**表命名、字段命名、类型一致性、实体建模与约束设计**上的不足，沉淀可直接落地的 **Schema v2 治理规范与持续演进 SOP**。

---

## 执行摘要：如何量化实现 ≥ 100 倍性能与可靠性跃升

当前 Loomind 将**高频实时协作状态、数 MiB 未压缩文档快照、全量历史版本、全局全文检索、公开只读高并发流量与强一致业务元数据**全部耦合在**单一区域、单一实例、10 GB 硬上限的 Cloudflare D1（SQLite）主库**中。单靠加几个索引无法突破单实例串行写入与跨洲 RTT 的物理天花板；必须结合 **SQLite 物理层纠偏 + 4 层边缘数据架构拆分（Edge Cache/KV + Durable Objects + D1 Read Replication + R2/Queues）** 才能实现数量级跃升：

| 核心维度 | 当前基线（代码实证与瓶颈测算） | 目标架构（4 层边缘数据架构） | 预期提升倍数 | 关键机制 |
| --- | --- | --- | --- | --- |
| **1. 实时协作写入并发** | 单 D1 Primary 串行写；每次编辑 POST 执行 6 条 SQL（含 6 次权限子查询 + 全房间窗口函数扫描 + `AUTOINCREMENT` 锁），全局上限约 **100–200 并发编辑者** | **≥ 50,000 并发编辑者 / ≥ 30,000 ops/s**（按导图分片为独立 Durable Object） | **100x – 300x** | 协作状态从全局单点 D1 迁出至 per-map Durable Object（WebSocket Hibernation + DO 独立 SQLite） |
| **2. 实时协作同步延迟 (p95)** | **2,000 – 2,300 ms**（2s HTTP 轮询 + 跨洲单区 D1 RTT） | **15 – 50 ms**（内存广播 WebSocket 推送） | **40x – 150x** | 淘汰 HTTP 轮询；Presence 纯内存态零落盘 |
| **3. 导图元数据读/写 I/O（1 MiB 大图）** | `WITHOUT ROWID` 中 `document` 位于第 5 列，读取其后的 `deleted_at`/`checkpoint_token` 需遍历 **~257 个 4 KiB 页（~1 MiB）** | **1–2 页（4–8 KiB）**，全局读走 D1 Read Replication | **120x – 250x I/O 降幅** | 拆除 6 张大载荷 `WITHOUT ROWID` 表，冷热分离 + 覆盖索引 + `withSession()` 就近读 |
| **4. 知识库保存索引开销（10 万节点规模）** | `DELETE FROM mindmap_topic_fts WHERE mindmap_id = ?` 因 `mindmap_id UNINDEXED` 触发 **全库 FTS5 扫描** + 同步阻塞写入 1,000 行（500–2,000 ms） | **O(ΔK) 按 rowid 增量更新（2–5 ms）+ Queue 异步解耦（保存路径 0 ms 阻塞）** | **100x – 1,000x** | External Content FTS5 + 节点内容哈希 diff + Cloudflare Queues 异步索引 |
| **5. 跨图全文 / 中文检索（10 万节点规模）** | 中文或精确查询命中 <20 条时必然回退 `LIKE '%...%'` **全库扫描 `mindmap_topic_index`** + 逐行 4 表权限子查询（300–1,500 ms） | **Trigram FTS5 + 预过滤可见图集（3–10 ms）** | **50x – 200x** | 彻底消除前导通配符 `LIKE`，双分词或 Trigram FTS5 覆盖 CJK 子串匹配 |
| **6. 公开分享页吞吐与源库压力** | 即使命中 Edge Cache 仍先查 1 次 D1；未命中查 2 次 D1 + N 次分块；单区源库上限 ~500 RPS | **≥ 100,000 RPS，D1 回源率 < 0.1%** | **200x – 1,000x** | 公开授权元数据放 Edge KV（撤销秒级生效）+ 不可变压缩快照直出 R2/CDN |
| **7. 单库有效存储容量** | D1 单库 10 GB 硬上限；未压缩 JSON + 20 历史版 + Base64(+33%) 导致约 **500 活跃用户即触顶拒写** | **近乎无限存储**；D1 仅存 <300B 元数据，同 10 GB D1 可承载 **> 100,000 用户 / 500 万张图** | **100x – 200x** | 正文/历史/Checkpoint/模板经 zstd/gzip 压缩（5–10x）并去重后外置 R2 |
| **8. 故障恢复粒度与数据可靠性** | 仅依赖 Free 计划 **7 天全库覆盖式 D1 Time Travel**（恢复 1 张图会抹掉全站他人写入）；存在静默数据漂移与孤儿泄漏 | **单图/单租户秒级无损恢复（RTO < 5s, RPO < 1m）+ ≥30 天异地逻辑归档 + 自动对账修复** | **可靠性量级跃升** | R2 不可变快照存证 + 定时逻辑备份 + 幂等键 + 强外键与 CHECK + 巡检 Cron |

---

## 第一部分：现状架构与深度性能瓶颈审查

### P0-1：物理存储反模式——6 张大载荷表错用 `WITHOUT ROWID` 与列序灾难（~250x I/O 放大）

SQLite 官方 `WITHOUT ROWID` 规范明确警示：**单行平均大小超过页大小的 1/20（4 KiB 页即 ~200 字节）的大文本/BLOB 表绝对不应使用 `WITHOUT ROWID`**，因为 `WITHOUT ROWID` 会将整行载荷直接内嵌在主键 B-Tree 叶子节点中，造成严重的 B-Tree 膨胀、层高增加与页分裂。

然而当前 Schema 中，**体积最大的 6 张大载荷表全部使用了 `WITHOUT ROWID`**：

| 表名 | 迁移来源 | 单行大载荷列与上限 | 错误点与后果 |
| --- | --- | --- | --- |
| `mindmaps` | `0002`–`0023` | `document`（最大 **1 MiB** JSON） | **最严重**：`document` 排在第 **5** 列，其后追加了 **12 个高频元数据列**（`updated_at`, `workspace_id`, `save_token`, `public_view_grant`, `viewers_can_comment`, `checkpoint_token`, `deleted_at`, `deleted_by`, `public_expires_at`, `public_password_hash`, `public_hide_notes`, `public_pinned_revision`） |
| `mindmap_revisions` | `0006`, `0019` | `document`（最大 **1 MiB** JSON） | `document` 排在第 **4** 列，位于 `saved_by`, `created_at`, `milestone_name`, `is_milestone` 之前 |
| `mindmap_document_blocks` | `0010` | `content`（256K 字符 ≈ **256–768 KiB**） | `WITHOUT ROWID` 主键 B-Tree 存超大文本块 |
| `mindmap_live_parts` | `0013` | `payload`（**384 KiB** Base64） | 每次协作轮询 `JOIN mindmap_live_parts` 查 `room` 都命中膨胀 B-Tree |
| `workspace_templates` | `0014` | `document`（最大 **1 MiB** JSON） | `document` 排在 `created_at` 之前 |
| `workspace_template_blocks` | `0014` | `content`（256K 字符 ≈ **256–768 KiB**） | 同 `mindmap_document_blocks` |

**为什么列序会引发 250 倍 I/O 放大？**
SQLite 记录格式严格按 `CREATE TABLE` / `ALTER TABLE ADD COLUMN` 的声明顺序串行存放列值。当 `document` 为 1 MiB 时，在 4 KiB 页大小下约跨越 **256 个溢出页（overflow pages）**。后续每一次 `ALTER TABLE mindmaps ADD COLUMN` 都把新元数据列挂在了 1 MiB 正文**之后**：
- **读放大**：即便 [permissions.ts](../apps/web/worker/permissions.ts) 的 `canViewMindmap` 或 [collab.ts](../apps/web/worker/collab.ts) 的 `GET /collab` 只查 `SELECT 1` 或 `SELECT m.revision, part.room`，只要 `WHERE` 条件读取了 `m.deleted_at`（第 12 列）、`m.checkpoint_token`（第 11 列）或 `m.workspace_id`（第 7 列），SQLite **仍必须在存储引擎层顺着溢出页链表爬完整个 1 MiB `document` 才能解码第 12 列**！这也从存储原理上解释了为何 [COLLAB_POLL_PERFORMANCE.md](./COLLAB_POLL_PERFORMANCE.md) 中去掉 `SELECT document` 后，512 KiB 导图单次 `SELECT 1` 权限检查在本地 D1 仍高达 **6.86 ms**（仅省了 D1→Worker 的序列化，未省掉 SQLite 引擎内部的溢出页遍历）。
- **版本列表读放大**：`GET /api/mindmaps/:id/revisions`（[drafts.ts](../apps/web/worker/drafts.ts)）只返回元数据列表，但因 `saved_by`/`created_at`/`milestone_name`/`is_milestone` 全在 `document` 之后，列出 20 个 1 MiB 历史版本最多需穿透 **~5,000 个溢出页（20 MiB）**！
- **写放大**：任何仅修改元数据的 `UPDATE`（如 `SET viewers_can_comment = ?`、`SET deleted_at = ?`、`SET workspace_id = ?`、`SET public_view_grant = ?`、`SET checkpoint_token = ?`）都会在 `WITHOUT ROWID` B-Tree 中**重写整条 1 MiB 记录与全部溢出页**！
- **非覆盖索引回表**：`GET /api/mindmaps` 使用 `mindmaps_owner_updated` 或 `idx_mindmaps_deleted`，均未覆盖 `title`/`revision`/`workspace_id`，被迫对每条导图回表扫描膨胀的 `WITHOUT ROWID` 主索引。

---

### P0-2：全局单点 D1 承载高频实时协作与 Presence（100x–300x 并发瓶颈）

检查 [apps/web/src/drafts/collab.ts](../apps/web/src/drafts/collab.ts) 与 [apps/web/worker/collab.ts](../apps/web/worker/collab.ts)：
- **高频轮询风暴**：有协作者在线时每 **2 秒** 一次 `GET /api/mindmaps/:id/collab`（单人活跃 5s、空闲 10s）；本地编辑每 250 ms、选区变化每 400 ms 触发一次 `POST /api/mindmaps/:id/collab`。
- **单次 `POST /collab` 的惊人放大（[collab.ts:196-263](../apps/web/worker/collab.ts)）**：
  1. `headQuery`：5 表 `LEFT JOIN`（`mindmaps` + `workspaces` + `workspace_members` + `mindmap_members` + `mindmap_live_parts`）；
  2. `INSERT INTO mindmap_crdt_updates ... SELECT ...`：重复执行第 **2** 次 `mapAccessSql(true)` + `CURRENT_ROOM` 子查询，且因 `AUTOINCREMENT` 额外写入 `sqlite_sequence` 页；
  3. `INSERT INTO mindmap_presence ... ON CONFLICT DO UPDATE`：重复执行第 **3** 次 `mapAccessSql()` + `CURRENT_ROOM`；
  4. `DELETE FROM mindmap_presence WHERE mindmap_id = ? AND updated_at < ?`：每次 POST 都尝试清理过期在线态，并执行第 **4** 次 `mapAccessSql()`；
  5. `DELETE FROM mindmap_crdt_updates ... ROW_NUMBER() OVER (ORDER BY seq DESC) ... SUM(octet_length(update_b64)) OVER (ORDER BY seq DESC)`：**每次编辑都全量扫描该图最多 200 条 CRDT 帧（最高 38 MiB Base64！）实时计算字节累加窗口函数**，并执行第 **5** 次 `mapAccessSql(true)`；
  6. `activePeersQuery`：再查 `mindmap_presence` 并执行第 **6** 次 `mapAccessSql()`！
- **单次 `GET /collab`（[collab.ts:120-156](../apps/web/worker/collab.ts)）**：单批 3 条查询重复执行 **3** 次 `mapAccessSql()`，且每次轮询都对最多 100 条增量帧跑 `SUM(octet_length(update_b64)) OVER (ORDER BY seq)`。
- **物理瓶颈测算**：Cloudflare D1 底层为单区域单主 SQLite 实例（全局串行写）。仅需 **200 名并发协作者**（50 个房间 × 4 人），轮询 + 选区心跳 + 编辑推送即可产生 **300+ 复杂读/s + 600–1,200 写语句/s**，迅速击穿单 D1 实例上限并拖垮全站登录、保存与列表接口。

---

### P0-3：知识库 FTS5 隐藏 O(N_global) 全库扫描删除炸弹 + 无索引 `LIKE '%...%'`（100x–1,000x 瓶颈）

检查 [0021_knowledge_index_and_links.sql](../apps/web/migrations/0021_knowledge_index_and_links.sql) 与 [apps/web/worker/knowledge.ts](../apps/web/worker/knowledge.ts)：

1. **保存与删除触发全库 FTS5 扫描（最高危定时炸弹！）**：
   - `mindmap_topic_fts` 定义为独立有内容表（非 External Content 表），且 **`mindmap_id UNINDEXED`**。
   - 在 SQLite FTS5 中，`UNINDEXED` 列不进入倒排索引，且虚表无法建普通二级 B-Tree 索引。
   - 因此 [knowledge.ts:36](../apps/web/worker/knowledge.ts) 的 `DELETE FROM mindmap_topic_fts WHERE mindmap_id = ?` **在每一次导图保存（`PUT /api/mindmaps/:id`）和硬删除时，都会全表扫描全库所有用户的全部 `mindmap_topic_fts` 记录**！
   - 当全库累计 50 万节点时，单个用户改一个字保存一次，D1 就要扫描 50 万行 FTS5 记录——直接引发 D1 行读账单爆炸与请求超时！
2. **同步阻塞主保存路径**：
   - [drafts.ts:202](../apps/web/worker/drafts.ts) 在保存成功返回前执行 `await syncKnowledgeIndex(db, id, parsedDoc)`，即使只修改了主题色或单个标题，也先删后插最多 **500 行 × 2 表 = 1,000 行（64+ 条批量 SQL）**，严重拖慢保存延迟。
3. **跨图搜索必然退化为全库 `LIKE '%...%'` 扫描**：
   - `mindmap_topic_fts` 使用 `tokenize='unicode61'`，**不支持中文/日文/韩文（CJK）分词**（连续汉字被视为单个巨型词元，搜子串无法命中 FTS5）。
   - [knowledge.ts:127-144](../apps/web/worker/knowledge.ts) 规定只要 FTS5 命中数 `< safeLimit`（默认 20——对绝大多数中文搜索和精确英文搜索几乎 100% 触发），就追加执行：
     `WHERE (idx.title LIKE '%...%' OR idx.body LIKE '%...%') AND mapAccessSql() ORDER BY m.updated_at DESC LIMIT ?`
   - 前导通配符 `LIKE '%...'` 无法走任何索引，**全表扫描所有用户的 `mindmap_topic_index`** 并对每条命中行计算 4 表权限子查询，再全量排序。
4. **冗余索引双倍写放大**：
   - `mindmap_topic_index` 已声明 `UNIQUE(mindmap_id, sheet_id, topic_id)`（自动生成以 `mindmap_id` 为前导列的唯一 B-Tree 索引），`0021` 又额外创建了 `idx_topic_index_map (mindmap_id)`，纯属 100% 冗余，每次 500 行重建白白多写一份 B-Tree。

---

### P0-4：高频热路径的查询放大、N+1 往返与零边缘缓存

1. **`GET /api/mindmaps` 与 `GET /api/v1/maps`（[drafts.ts:43-59](../apps/web/worker/drafts.ts)、[agent-api.ts:242-261](../apps/web/worker/agent-api.ts)）**：
   - `WHERE m.deleted_at IS NULL AND (m.owner = ? OR m.workspace_id IN (SELECT ... UNION SELECT ...) OR m.id IN (SELECT ...)) ORDER BY m.updated_at DESC, m.id`
   - 跨 3 个条件的 `OR` 使 SQLite 无法利用单一索引顺序输出，需合并多路结果、回表 1 MiB `WITHOUT ROWID` 取 `title`/`revision`/`workspace_id` 再做临时 B-Tree 排序。且 `GET /api/mindmaps` 连 `LIMIT` 都没有（与 `/api/v1/maps` 的 `LIMIT 200` 不一致）。
2. **`authenticateApiToken` 将所有只读 Agent/MCP 请求变成全局主库写入（[api-tokens.ts:54](../apps/web/worker/api-tokens.ts)）**：
   - 每次 API Token 鉴权（哪怕是高频 `GET /api/v1/knowledge/search`）都同步执行 `await db.prepare("UPDATE api_tokens SET last_used_at = ... WHERE id = ?").run()`，强行把只读请求锁死在 D1 Primary 串行写队列上！
3. **`readPublicMap` 命中 Edge Cache 仍回源 D1，未命中查库 2+N 次（[public-links.ts:167-254](../apps/web/worker/public-links.ts)）**：
   - 即使 Edge Cache 命中（209–223 行），代码仍先同步查一次 D1 验证 `public_view_grant` 与过期时间；
   - 缓存未命中时，先查 `mindmaps` 元数据（RT #1），再查 `mindmaps.document`（RT #2），若为分块文档再查 `mindmap_document_blocks`（RT #3）——对同一张表查了两遍；一旦公开分享被大流量转发，D1 会瞬间被打穿。
4. **`handleNodeReviews` 多轮串行往返 + 缺索引 + N+1 分块拉取（[reviews.ts:40-156](../apps/web/worker/reviews.ts)）**：
   - `GET /comments`：先 `await mindmapPermission`（RT #1）→ 再 `db.batch` 且重复套 `WITH permit AS (mapPermissionSql)`（RT #2）→ 再串行查 `unreadCount`（RT #3）！
   - `openCount`（`WHERE mindmap_id = ? AND resolved_at IS NULL`）与 `unreadCount`（`WHERE mindmap_id = ? AND created_at > ? AND author != ?`）均无对应索引，每次打开评论面板全扫该图全部讨论。
   - `POST /comments` 发新讨论时调用 `unpackDocumentSheets`（[document-storage.ts:137-154](../apps/web/worker/document-storage.ts)），在 `for (const digest of digests)` 循环里**逐块串行 `await db.prepare(...)`**（N+1 往返），仅为了确认某个 `topicId` 是否存在！
5. **未启用 Cloudflare D1 Read Replication（Sessions API）**：
   - 全仓库无 `withSession()` 调用，全球所有只读请求均跨越公网直连单一区域主库。

---

### P0-5：10 GB 单库容量硬上限与零生命周期治理（TTL/GC 缺失）

- **容量测算**：Cloudflare D1 单库硬上限 10 GB。当前正文未压缩（JSON 压缩率通常 5x–10x），Loro Checkpoint（最高 8 MiB）与 CRDT 帧以 Base64 存放（+33% 体积膨胀），每张图保留 20 个普通历史版 + 无限里程碑版。仅 **500 名重度用户 × 20 张图 × 20 版本 × 50 KiB ≈ 10 GB**，即触发整库拒写事故。
- **6 类永不回收的垃圾数据**：
  1. `mindmaps` 软删除（`deleted_at IS NOT NULL`）无 30 天自动物理清理任务，回收站导图及其 20 份历史、分块、AI 对话、CRDT 帧、FTS5 索引永久占库；
  2. `ai_usage_daily` 历史日期行永不清理；
  3. `share_invites`（已过期/已撤销）与 `direct_invites`（已过期/已拒绝/已接受/已撤销）永不清理；
  4. `api_tokens`（已撤销）永不清理；
  5. `mindmap_crdt_updates` 当房间切换/重置后，旧 `room` 残留的最多 200 条帧（最高 38 MiB）永不主动清理；
  6. `agent-api.ts` 写入后遗留的旧 `mindmap_live_parts` 与无限增长的 `mindmap_revisions`（见第二部分 R4）。

---

### P0-6：现有索引体检总表

| 表名 | 当前索引问题 | 具体位置 / SQL | 优化动作 |
| --- | --- | --- | --- |
| `mindmaps` | `mindmaps_owner_updated (owner, updated_at DESC)` 与 `idx_mindmaps_deleted (owner, deleted_at, updated_at DESC)` 重叠，且均非覆盖索引 | `0002`, `0019` | 合并为部分覆盖索引 `(owner, updated_at DESC, id, title, revision, workspace_id) WHERE deleted_at IS NULL` + 回收站专用 `(owner, deleted_at DESC, id) WHERE deleted_at IS NOT NULL` |
| `mindmaps` | `mindmaps_workspace_updated (workspace_id, updated_at DESC)` 包含大量 `workspace_id IS NULL` 的个人图与已删除图 | `0004` | 改为部分覆盖索引 `(workspace_id, updated_at DESC, id, title, revision, owner) WHERE workspace_id IS NOT NULL AND deleted_at IS NULL` |
| `mindmap_topic_index` | `idx_topic_index_map (mindmap_id)` 与 `UNIQUE(mindmap_id, sheet_id, topic_id)` **100% 冗余** | `0021` | 直接 `DROP INDEX idx_topic_index_map` |
| `mindmap_topic_fts` | `mindmap_id UNINDEXED` 导致 `DELETE WHERE mindmap_id = ?` 全库扫描 | `0021`, `knowledge.ts:36` | 改造为 External Content FTS5（`content='mindmap_topic_index', content_rowid='id'`），按 `rowid` O(K) 删除 |
| `mindmap_review_threads` | 缺少 `resolved_at` 与 `created_at` 索引，导致 `openCount`/`unreadCount`/状态筛选全扫 | `0012`, `reviews.ts:75-90` | 新增 `(mindmap_id, id DESC) WHERE resolved_at IS NULL` 与 `(mindmap_id, created_at DESC, author)` |
| `mindmap_presence` | 缺少 `(mindmap_id, actor)` / `(actor)` 索引，退空间/踢成员/移入个人空间删在线态需全扫 | `0007`, `workspaces.ts:90`, `sharing.ts:242` | Phase 0 补索引 `(actor, mindmap_id)`；Phase 2 随 Presence 迁入 DO 内存后彻底删表 |
| `mindmap_crdt_updates` | `mindmap_crdt_updates_map_seq (mindmap_id, seq)` 与 `mindmap_crdt_updates_map_room_seq (mindmap_id, room, seq)` 双重维护 | `0007`, `0016` | 若按房间独立清理可去冗余；Phase 2 彻底迁入 DO |
| `workspace_members` / `mindmap_members` | 查 `WHERE workspace_id = ? AND lower(email) = ?` 无表达式索引，且写入未强制小写 | `0015`, `sharing.ts:116` | 写入强制 `lower(trim(email))` 并建 `(workspace_id, email)` / `(mindmap_id, email)` 索引 |
| `mindmap_revisions` | 列出版本需穿透 1 MiB `document` 溢出页 | `0006`, `0019` | 冷热拆分后建覆盖索引 `(mindmap_id, revision DESC, title, saved_by, created_at, is_milestone, milestone_name)` |

---

## 第二部分：可靠性、数据一致性与安全缺陷审查

除性能外，逐行核对 17 个 Worker 模块后发现 **7 类高危可靠性与一致性缺陷**，即使当前低并发也会导致数据静默损坏或权限越界：

### R1：外键约束覆盖严重断层，删除路径易产生孤儿数据
- 以下子表**完全没有 `REFERENCES mindmaps(id) ON DELETE CASCADE`**：
  - `mindmap_revisions`（`0006`）
  - `mindmap_crdt_updates`（`0007`）
  - `mindmap_presence`（`0007`）
  - `mindmap_ai_messages`（`0008`）
- `mindmaps.workspace_id REFERENCES workspaces(id)`（`0004`）未声明 `ON DELETE SET NULL`，完全依赖应用层手动 `UPDATE`（[workspaces.ts:72](../apps/web/worker/workspaces.ts)）。
- `mindmap_cross_links.target_map_id` 无外键，目标导图被物理删除后留下悬挂引用；`share_invites` / `direct_invites` 采用多态 `(type, resource_id)` 无法加外键，物理删除导图时只按 `created_by = ?` / `inviter_subject = ?` 清理，未来若引入所有权转让将产生孤儿邀请。

### R2：回收站（软删除）过滤遗漏，导致已删除导图可被分享、移动或转模板
`permissions.ts` 严格过滤了 `m.deleted_at IS NULL`，但以下多处业务 SQL 遗漏了该条件：
- [sharing.ts](../apps/web/worker/sharing.ts) 的 `requireResourceOwner`（40 行）、`activeInvitation`（59 行）、`ownerCheckSql`（119 行）、成员管理（203–246 行）、撤销链接（285 行）与收件箱接受邀请（375–450 行）均未检查 `m.deleted_at IS NULL`——**允许对已移入回收站的导图创建/列表/接受分享邀请与管理成员**！
- [workspaces.ts:106-127](../apps/web/worker/workspaces.ts)：可将回收站中的导图在不同工作空间之间移动。
- [workspace-templates.ts:36-39](../apps/web/worker/workspace-templates.ts)：可将回收站中的导图保存为团队模板。

### R3：公开链接固定版本（`public_pinned_revision`）会被自动淘汰，导致外链损坏
- 用户在 [public-links.ts:107-115](../apps/web/worker/public-links.ts) 将公开链接固定到历史版本（如 `rev = 5`），但该版本并未被强制标记为 `is_milestone = 1`（或建立外键/保护锁）。
- 导图继续编辑超过 20 次后，[drafts.ts:194-199](../apps/web/worker/drafts.ts) 会删除 `rev = 5` 并通过 `pruneBlocks` 物理删除其分块！此后匿名访客打开“固定版本”链接时，[public-links.ts:226-235](../apps/web/worker/public-links.ts) 查不到 `rev = 5` 会**静默降级为展示最新草稿**（造成未发布草稿意外泄露！）。

### R4：多写入入口语义分叉导致存储泄漏与搜索漏索引
- **Agent API 写入泄漏（[agent-api.ts:353-368](../apps/web/worker/agent-api.ts)）**：`POST /api/v1/maps/:id/commands` 每次写入都会插入 `mindmap_revisions` 并替换 `checkpoint_token`，但**从未执行超 20 版裁剪、`pruneBlocks`，也从未删除旧 `mindmap_live_parts`**，高频 Agent 写入将无限堆积历史版本与协作快照分片。
- **搜索索引失步**：
  - [drafts.ts:264-280](../apps/web/worker/drafts.ts)（回收站“恢复为副本”）与 [workspace-templates.ts:55-68](../apps/web/worker/workspace-templates.ts)（从模板新建导图）均**未调用 `syncKnowledgeIndex`**，新建的导图在二次编辑前无法被全文检索发现；
  - [drafts.ts:202](../apps/web/worker/drafts.ts) 对 `syncKnowledgeIndex` 使用 `.catch(() => {})` 吞掉异常，缺乏重试队列与对账机制，一旦失败即永久漂移。

### R5：`account_entitlements` 表存在“声明与执行脱节”
- `0025_account_plans.sql` 创建了 `account_entitlements`（含 `plan_tier`, `status`, `ai_daily_limit`, `mcp_enabled`），并在 [plans.ts](../apps/web/worker/plans.ts) 向前端展示；
- 但 [ai.ts:37-39](../apps/web/worker/ai.ts) 的 `getQuotaLimit(env)` 只读取静态环境变量 `env.AI_PRO_DAILY_LIMIT`，**完全忽略 `account_entitlements.ai_daily_limit` 与 `status`**；
- [agent-api.ts:221-229](../apps/web/worker/agent-api.ts) 也**从未校验 `account_entitlements.mcp_enabled`**。表字段沦为展示摆设，商业化计费上线时存在绕过风险。

### R6：约束退化、无幂等键与灾备粒度不足
- **后期迁移丢弃 `CHECK` 纪律**：`0019`–`0025` 新增列缺失 6+ 个基础约束（`is_milestone IN (0,1)`、`public_hide_notes IN (0,1)`、`presenting IN (0,1)`、`mcp_enabled IN (0,1)`、`ai_daily_limit >= 0`、`api_tokens.scope IN ('maps:read','maps:write')`、`length(api_tokens.token_hash) = 64`、`public_pinned_revision > 0`）。
- **无请求幂等键（Idempotency-Key）**：`POST /api/workspaces`、`POST /api/mindmaps/:id/comments`、`POST /api/mindmaps/:id/collab`、`POST /api/v1/maps` 在弱网重试时会重复插入脏数据。
- **灾备短板（[DEPLOYMENT.md](./DEPLOYMENT.md)）**：当前仅依赖 Free 计划 7 天 D1 Time Travel；Time Travel 只能**全库原地回滚**，无法恢复单用户误删数据，且无自动化逻辑备份与数据一致性巡检。

### R7：安全与身份标识隐患
- **弱口令哈希与计时侧信道（[public-links.ts:13-25](../apps/web/worker/public-links.ts)）**：`public_password_hash` 仅用单轮 `SHA-256(salt + ":" + password)` 且用 `===` 比较字符串。应改用 Web Crypto 原生 `PBKDF2-SHA256`（≥ 100,000 次迭代，带算法版本前缀如 `pbkdf2_sha256$100000$...`）+ 恒定时间比对（`crypto.subtle.timingSafeEqual`）。
- **评论表混淆主身份与可变邮箱（[reviews.ts:40, 85](../apps/web/worker/reviews.ts)、[agent-api.ts:408](../apps/web/worker/agent-api.ts)）**：`mindmap_review_threads.author`/`resolved_by` 与 `mindmap_review_replies.author` 存储了可变 `email`（Agent 甚至拼入了 `" (Agent)"`），而 `mindmap_review_reads` 存的却是不可变 `user_sub`，导致未读统计依赖字符串比对且邮箱变更即失效。

---

## 第三部分：≥ 100 倍性能与可靠性目标架构与演进方案

### 3.1 目标架构：4 层 Cloudflare 边缘数据分层（Hot / Warm / Cold / Async）

核心思想：**让每一种存储引擎只做它最擅长的事**——D1 回归小而精的强一致关系元数据，协作归 Durable Object，大对象与历史归 R2，热点只读元数据归 Edge KV/Cache，派生索引与清理归 Queues + Cron。

```text
                        ┌──────────────────────────────────────────────┐
                        │        Browser (IndexedDB v3: meta+blobs)    │
                        └───────────┬───────────────────────┬──────────┘
                                    │ HTTP/REST             │ WebSocket (wss://)
                                    ▼                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Cloudflare Workers (API / Edge Gateway)                  │
├──────────────────────┬───────────────────────┬───────────────────────────────┤
│ Tier 0: Edge Cache   │ Tier 1: Durable Obj.  │ Tier 2: D1 + Read Replication │
│ & Workers KV         │ (Per-Map Room Actor)  │ (env.DB.withSession bookmark) │
│                      │                       │                               │
│ - 公开链接授权/撤销  │ - WebSocket 广播<50ms │ - 精简元数据 (<300B/行)       │
│ - 不可变快照 CDN 缓存│ - Presence 纯内存态   │ - ACL / 成员 / 邀请 / 评论    │
│ - API Token 负缓存   │ - DO SQLite 存近期帧  │ - External Content FTS5       │
│   (D1 回源 <0.1%)    │ - 空闲自动 Hibernation│   (unicode61 + trigram)       │
│                      │   (水平分片 100x+写)  │ - 强 FK / CHECK / 幂等键      │
└──────────┬───────────┴───────────┬───────────┴───────────────┬───────────────┘
           │                       │ Async Checkpoint Flush    │ Enqueue Events
           │                       ▼                           ▼
           │           ┌───────────────────────┐   ┌───────────────────────────┐
           └──────────►│ Tier 3: Cloudflare R2 │   │ Cloudflare Queues + Cron  │
                       │ (Content-Addressed)   │   │                           │
                       │ - zstd/gzip 正文快照  │   │ - 异步增量更新 FTS5/反链  │
                       │ - 历史版本/里程碑     │   │ - @提及通知扇出           │
                       │ - Loro Checkpoints    │   │ - 每日 R2 逻辑增量灾备    │
                       │ - 团队模板快照        │   │ - 30天回收站/过期邀请 GC  │
                       │ - 每日异地逻辑备份    │   │ - 孤儿块/索引一致性巡检   │
                       └───────────────────────┘   └───────────────────────────┘
```

### 3.2 五大核心技术改造支柱

#### 支柱一：彻底冷热分离与压缩内容寻址（解决 P0-1 与 P0-5，I/O 降 120x–250x，容量扩 100x+）
1. **将 6 张大载荷表从 `WITHOUT ROWID` 改造为标准 RowID 表并剥离正文**：
   - `mindmaps` 瘦身为纯元数据表（单行 ~200–300 字节），新增 `content_hash TEXT`、`content_bytes INTEGER`、`storage_backend TEXT ('d1'|'r2')`、`created_at_ms INTEGER`、`live_room_id TEXT`、`live_cursor INTEGER`；
   - 新建统一内容寻址对象表 `content_blobs (sha256 TEXT PRIMARY KEY, encoding TEXT CHECK (encoding IN ('raw','gzip','zstd')), byte_size INTEGER, raw_bytes INTEGER, payload BLOB, r2_key TEXT, created_at_ms INTEGER)`（普通 RowID 表！）；
   - 当启用 R2（Phase 1）时，`payload` 置 `NULL`、正文经 `gzip`/`zstd` 压缩后按 `blobs/<sha256[0:2]>/<sha256>` 写入 R2（`Cache-Control: public, max-age=31536000, immutable`）；`mindmap_document_blocks` 与 `workspace_template_blocks` 两张重复分块表合并淘汰，**同内容导图、历史版本、副本、模板天然全局去重零拷贝**！
   - `mindmap_revisions` 与 `workspace_templates` 仅存 `content_hash` 引用，列表查询再也无需穿透 MiB 级溢出页；`mindmap_public_links` 从 `mindmaps` 拆出为独立 1:N 表，并为 `pinned_revision` 加保护（淘汰历史版本 SQL 增加 `AND NOT EXISTS (SELECT 1 FROM mindmap_public_links l WHERE l.mindmap_id = r.mindmap_id AND l.pinned_revision = r.revision AND l.revoked_at_ms IS NULL)`）。

#### 支柱二：实时协作迁出 D1 至 Per-Map Durable Objects（解决 P0-2，并发提 100x–300x，延迟降 40x–150x）
1. **Per-Map Actor 分片**：以 `mapId` 路由至独立 `MindmapRoomDO`（使用 Durable Objects SQLite 存储 + **WebSocket Hibernation API**，无活跃连接时零计费休眠）。
2. **数据面彻底卸载 D1**：
   - **Presence（光标/选区/视口/Follow-Me）**：100% 驻留 DO 内存，**0 磁盘写、0 SQL、0 TTL 清理查询**；
   - **CRDT 增量帧**：客户端通过 WebSocket 推送二进制 `ArrayBuffer`（省去 33% Base64 膨胀），DO 直接内存广播给房间内其他连接（p95 延迟从 2,200 ms → **< 50 ms**），并追加写入 DO 私有 SQLite WAL；
   - **权限校验缓存**：WebSocket 握手阶段鉴权一次（校验 D1/KV 权限与版本），成员被移除或降权时由管理接口同步给对应 `MindmapRoomDO` 推送 `revoke` 指令即时断开/降级；
   - **快照落盘（Write-Behind）**：按时间窗口（如静默 5 秒 / 每 50 帧 / 最后一人离开）将合并后的 Loro Snapshot 与 JSON 文档压缩写入 R2，并向 D1 执行一次轻量元数据 `revision` CAS 更新。D1 写入量锐减 **95%+**！

#### 支柱三：知识库检索与索引重构（解决 P0-3，写提速 100x–1,000x，读提速 50x–200x）
1. **External Content FTS5 消除全库删除扫描**：
   ```sql
   CREATE VIRTUAL TABLE mindmap_topic_fts USING fts5(
     title,
     body,
     content='mindmap_topic_index',
     content_rowid='id',
     tokenize='trigram' -- 支持 CJK 与任意子串极速匹配，彻底淘汰 LIKE '%...%'
   );
   ```
   - 删除单张导图的索引时，先查出该 `mindmap_id` 对应的 `mindmap_topic_index(id, title, body)`（走主键/唯一索引 O(K)），再逐条或触发器执行 `INSERT INTO mindmap_topic_fts(mindmap_topic_fts, rowid, title, body) VALUES('delete', old.id, old.title, old.body)`——**复杂度从 O(N_global) 降至 O(K_map)**！
   - 若同时需要英文词干/前缀相关性排序，可维护轻量双索引（`unicode61` 用于词元排序 + `trigram` 用于 CJK 及子串检索），彻底删除 `LIKE '%...%'` 全表扫描路径。
2. **内容哈希跳过 + 异步队列解耦**：
   - 在 `mindmaps` 上记录 `text_index_hash`（所有节点文本拼接哈希）；修改布局/样式/颜色时哈希不变，**直接 0 SQL 跳过索引重建**；
   - 索引更新与跨图反链提取通过 `ctx.waitUntil()`（Phase 0）或 Cloudflare Queues（Phase 3）异步执行并带死信重试，彻底把保存接口延迟与知识图谱解耦。
3. **搜索查询权限前置收窄**：
   - 先查出当前 `user_id` 可访问的 `mindmap_id` 列表（或通过用户级轻量 `user_accessible_maps` 缓存），再与 FTS5 结果做主键交集，避免在 FTS5 每一条全局候选行上重复评估 4 表 `mapAccessSql()`。

#### 支柱四：热路径 SQL、D1 Read Replication 与边缘缓存优化（解决 P0-4，读吞吐提 50x–1,000x）
1. **启用 D1 Read Replication（Sessions API）**：
   - 在 Worker 请求入口统一使用 `const session = env.DB.withSession(bookmark)`，并在写接口响应头下发 `X-Loomind-DB-Bookmark`（客户端自动回传），实现**跨洲只读请求就近读副本（RTT 从 150–300 ms → 5–20 ms）**同时保证**单用户读己之所写（Read-Your-Writes）因果一致性**。
2. **`GET /api/mindmaps` 重写为索引驱动的 `UNION` + 游标分页**：
   - 将单句 3-way `OR` 拆成 3 个各自命中覆盖索引的分支（自有图、所属工作空间图、直邀单图），在外层 `UNION` 后按 `(updated_at_ms DESC, id)` 取 `LIMIT 100` + 游标分页。
3. **`api_tokens.last_used_at` 写节流**：
   - 仅当 `last_used_at_ms IS NULL OR now - last_used_at_ms > 300_000`（5 分钟）时，通过 `ctx.waitUntil()` 异步更新，消除只读 API 的主库写竞争。
4. **公开分享页边缘卸载（D1 回源 < 0.1%）**：
   - `managePublicLink` 修改/撤销链接时双写 Workers KV（key: `pub:<mapId>`，value: `{ grantId, revision, pinnedRevision, expiresAtMs, passwordHash, hideNotes, contentHash }`）；
   - `readPublicMap` 先读 Edge Cache / KV 校验权限与密码，正文按 `contentHash` 直出 R2 + Cloudflare CDN，**彻底摆脱 D1 吞吐限制**。
5. **评论面板单批次化 + 节点存在性查索引**：
   - `GET /comments` 合并为 1 次 `db.batch`（消除 3 次串行 RT）；`POST /comments` 优先用 `mindmap_topic_index` 校验节点存在（仅当索引滞后时回退读取快照），彻底消除 N+1 分块读取。

#### 支柱五：可靠性工程体系与客户端 IndexedDB v3 升级（解决 R1–R7）
1. **全链路可靠性 5 道防线**：
   - **约束防线**：全量补齐外键（含 `ON DELETE CASCADE` / `ON DELETE SET NULL`）与枚举/布尔/长度 `CHECK` 约束；所有查询封装统一 `activeMindmapPredicate()` 杜绝漏掉 `deleted_at_ms IS NULL`。
   - **幂等防线**：新增 `idempotency_keys (user_id, key, route, status_code, response_json, expires_at_ms)`（TTL 24 小时），覆盖创建工作空间、创建导图、发表评论、创建邀请等非幂等 `POST`。
   - **权益强一致防线**：`ai.ts` 与 `agent-api.ts` 统一通过 `resolveUserEntitlement(db, userId)` 读取 `account_entitlements`（附带短时边缘缓存）真正执行 `ai_daily_limit`、`mcp_enabled` 与 `status`。
   - **周期治理 Cron（Cloudflare Cron Triggers）**：
     - 每日清理超过 30 天的回收站导图、过期/已终结邀请、过期幂等键、90 天前历史配额行、无引用孤儿 `content_blobs`；
     - 每日校验 FTS5 与 `mindmaps` 版本一致性（自动补齐漏索引的导图）并上报指标到 Analytics Engine；
   - **租户级灾备与验证（RPO < 1m, 单图 RTO < 5s）**：
     - 每日定时将核心关系表导出加密 NDJSON 快照归档至独立 R2 备份桶（保留 30–90 天），结合 R2 不可变 `content_blobs` 实现**单图/单用户秒级定向恢复**，不再依赖破坏全站写入的整库 D1 Time Travel；定期在 Staging 环境演练恢复脚本。
2. **客户端 IndexedDB v3 配套升级（[persistence.ts](../apps/web/src/persistence.ts)）**：
   - 在保留 [RECOVERY_RUNBOOK.md](./RECOVERY_RUNBOOK.md) 兼容策略的前提下，规划将单 ObjectStore `docs` 拆为 `map_meta`（纯小对象，带 `[owner, updatedAt]` 二级索引）与 `map_blobs`（按 `contentHash` 存压缩 JSON / 二进制 Loro Checkpoint），避免列表页打开时反序列化多 MiB 导图正文。

---

### 3.3 四阶段零停机实施路线图（严格遵守 [DEPLOYMENT.md](./DEPLOYMENT.md) 生产红线）

> **生产约束**：在未提前于生产 Cloudflare 账号创建 R2 / DO / KV / Queues 绑定前，严禁直接修改 [wrangler.jsonc](../apps/web/wrangler.jsonc) 引入强绑定。以下 4 阶段确保每个 PR 均可独立部署、灰度与安全回滚。

| 阶段 | 周期 | 基础设施变更 | 核心交付（PR 切片） | 量化收益 |
| --- | --- | --- | --- | --- |
| **Phase 0：纯 D1 止血与纠偏** | 1–2 周 | **无新增绑定**（仅 D1 迁移 + Worker 代码） | 1. External Content FTS5 + `trigram` 消除全库扫描与 `LIKE`；<br>2. 拆分 `mindmaps`/`mindmap_revisions` 正文至 RowID 附表（消除 `WITHOUT ROWID` 溢出页灾难）；<br>3. 优化 `collab.ts`（去 6x 权限子查询、加 `byte_size`、降频 prune）、`api_tokens` 写节流、`reviews.ts` 合批与补索引、`GET /mindmaps` `UNION` 重写；<br>4. 修复 R1–R7（补 `deleted_at IS NULL`、保护 `public_pinned_revision`、修 `agent-api` 泄漏、启用 `account_entitlements`、升级 PBKDF2 口令哈希） | 列表/元查询 **20x–100x**；保存索引 **100x+**；彻底消除 7 类数据一致性漏洞 |
| **Phase 1：冷热分离 + 边缘加速** | 2–3 周 | 开通 **D1 Read Replication** + 预建 **R2 桶** + **KV** + **Cron** | 1. 接入 `env.DB.withSession()` 读写书签；<br>2. 上线 `content_blobs` 双写压缩存储至 R2，回填历史版本与模板块，淘汰 `mindmap_document_blocks` 与 `workspace_template_blocks`；<br>3. 公开分享页切至 KV + R2 + Edge Cache；<br>4. 上线 Cron 每日 GC、一致性巡检与 R2 增量灾备 | 容量上限提升 **100x+**；公开页吞吐 **200x–1,000x**；跨洲读延迟降 **5x–15x**；支持单图级灾备恢复 |
| **Phase 2：协作引擎迁出至 DO** | 3–5 周 | 预建 **Durable Objects**（SQLite + Hibernation） | 1. 实现 `MindmapRoomDO` WebSocket 房间协议与前端灰度开关；<br>2. Presence 迁内存，CRDT 增量改二进制帧，定时刷快照至 R2 + D1；<br>3. 观察期结束后下线 `mindmap_crdt_updates`、`mindmap_presence`、`mindmap_live_parts` | 协作并发 **100x–300x**；端到端同步延迟 **40x–150x**；全局 D1 写负载降 **95%+** |
| **Phase 3：Schema v2 治理与异步管线** | 持续迭代 | 预建 **Cloudflare Queues** | 1. 知识索引/反链/@提及接入 Queues 异步解耦；<br>2. 按第五部分 SOP 逐步演进表名与字段规范（`users`、`quota_counters`、`mindmap_public_links`、`mindmap_review_mentions`、统一 `*_at_ms`）；<br>3. 升级前端 IndexedDB v3 | 全链路架构彻底解耦，代码可维护性与长期演进成本大幅下降 |

---

## 第四部分：现有表命名与字段设计的系统性不足分析

以下针对当前 **24 个活跃数据库对象** 进行全面诊断，供你作为持续重构清单。

### 4.1 七大系统性设计不足

#### 不足 1：表命名领域边界分裂、语义漂移与同构表割裂
- **领域前缀不一致**：24 张表中 11 张带 `mindmap_`、4 张带 `workspace_`，但同属协作分享域的 `share_invites` / `direct_invites`、账户域的 `api_tokens` / `account_entitlements`、用户偏好 `workspace_sidebar_orders`（实际按用户而非工作空间存储！）命名规则各自为政。
- **表名撒谎（语义严重漂移）**：`ai_usage_daily` 叫 `daily`，但 [ai-search.ts:486](../apps/web/worker/ai-search.ts) 往里写入 `('search:tavily', date('now', 'start of month'), 'pro', 1)` 把**全局月度搜索额度**伪装成“按日 Pro AI 额度”，历史上还塞过 `voice:*`（已在 `0026` 清理），极易引发误删事故。
- **同构表重复建设**：`mindmap_document_blocks` 与 `workspace_template_blocks` 字段与语义完全同构，却拆成两张表，导致保存模板和从模板建图都必须全量复制块内容；`mindmap_live_parts` 命名含糊，看不出是 CRDT 检查点分片。
- **索引命名两套风格混用**：`0002`–`0018` 用 `<table_name>_<purpose>`（如 `mindmaps_owner_updated`、`direct_invites_inbox`），`0019`–`0022` 突变为 `idx_<short_name>`（如 `idx_mindmaps_deleted`、`idx_topic_index_map` 还漏了表名前缀）。

#### 不足 2：同一“用户身份”概念在全库有 7 种不同列名，且混用主 ID 与 Email！
这是当前 Schema 最突出的字段命名熵增问题：

| 概念 | 现有列名变体（全库） | 所在表 | 隐患 |
| --- | --- | --- | --- |
| **用户主标识（Google `sub`）** | `owner`、`subject`、`user_sub`、`actor`、`saved_by`、`created_by`、`deleted_by`、`inviter_subject`、`bucket_key`（拼 `'sub:'` 前缀！） | 横跨 18 张表 | 开发者极易写错列名或混用前缀；跨表联查与权限抽象极其别扭 |
| **用户邮箱** | `email`、`user_email`、`inviter_email`、`invitee_email`、以及**隐式塞进 `author` / `resolved_by`** | `workspace_members`, `mindmap_members`, `api_tokens`, `direct_invites`, `mindmap_review_threads`, `mindmap_review_replies` | 同一 `author` 列既存邮箱又被 Agent 拼 `" (Agent)"`；`mindmap_review_reads` 用 `user_sub` 却要跟 `author`(email) 配合算未读数！ |
| **导图 ID** | `id`、`mindmap_id`、`source_map_id` / `target_map_id`、`resource_id` | `mindmaps`、多数子表、`mindmap_cross_links`、邀请表 | `mindmap_cross_links` 突然把 `mindmap_id` 缩写成 `map_id`，破坏全局一致性 |

#### 不足 3：时间戳类型与单位严重分裂（甚至同一张表内自相矛盾！）
全库同时混用 **3 种时间表示法**，连同名字段在不同表里类型都相反：

| 列名 | 类型与单位 | 所在表 | 矛盾点 |
| --- | --- | --- | --- |
| `created_at` | `TEXT`（ISO-8601） | `workspaces`, `share_invites`, `direct_invites`, `mindmap_revisions`, `api_tokens` 等 | 占 24 字节，比 `INTEGER`（6 字节）大 **4 倍**；同时混用 SQLite `strftime` 与 JS `toISOString()` |
| `expires_at` | `INTEGER`（epoch ms） | `share_invites`, `direct_invites` | **同一张 `share_invites`/`direct_invites` 表中 `created_at` 是 TEXT，`expires_at` 和 `revoked_at`/`responded_at` 却是 INTEGER！** |
| `public_expires_at` | `TEXT`（ISO-8601） | `mindmaps` | 同为过期时间，与 `share_invites.expires_at` 类型相反！ |
| `revoked_at` | `INTEGER` vs `TEXT` | `share_invites`（**INTEGER**）vs `api_tokens`（**TEXT**） | **完全相同的列名，两张表类型完全相反！** |
| `updated_at` | `TEXT` vs `INTEGER` | 其余 6 张表（**TEXT**）vs `mindmap_presence`（**INTEGER**） | **完全相同的列名，类型相反！** |
| `day_utc` | `TEXT`（`YYYY-MM-DD`） | `ai_usage_daily` | 按月统计时硬塞每月 1 号字符串 |

#### 不足 4：`mindmaps` 演变为 17 列“上帝表（God Table）”，同时缺少 `created_at`
`mindmaps` 被不断 `ALTER TABLE ADD COLUMN` 堆叠了 **5 种完全不同变化频率的职责**：
1. 核心文档元数据（却唯独**漏了 `created_at`**，无法统计创建趋势或按创建时间排序！）；
2. 最大 1 MiB 的大文档正文 `document`；
3. 内部并发控制令牌 `save_token`、`checkpoint_token`；
4. 5 列稀疏的公开分享配置（`public_view_grant`, `public_expires_at`, `public_password_hash`, `public_hide_notes`, `public_pinned_revision`——95% 以上行全为 NULL，且强行把公开链接锁死为 1:1 无法支持一图多外链）；
5. 评论权限开关 + 软删除字段（`viewers_can_comment`, `deleted_at`, `deleted_by`）。

#### 不足 5：缺失 `users` 主表与基础审计列
- 全库没有 `users` 表，导致用户邮箱冗余拷贝在 7 张表中，且既无统一的大小写归一化约束（`email` 未强制小写），也无法维护用户昵称/头像/偏好/最近活跃时间。
- `mindmaps`、`workspace_members`、`mindmap_members`、`workspace_sidebar_orders`、`mindmap_document_blocks`、`mindmap_live_parts` 全部缺失 `created_at`；`workspaces`、`mindmap_review_threads`、`mindmap_review_replies`、`workspace_templates` 缺失 `updated_at`。

#### 不足 6：物理存储、JSON 列与二进制编码设计粗糙
- **大小表 `WITHOUT ROWID` 颠倒**：6 张存 256 KiB–1 MiB 的大表错用 `WITHOUT ROWID`，而 4 张真正适合 `WITHOUT ROWID` 的纯 KV/关系小表（`mindmap_review_reads`, `mindmap_cross_links`, `account_entitlements`, `api_tokens`）却没用。
- **滥用 `AUTOINCREMENT`**：5 张表用了 `AUTOINCREMENT`（额外锁写 `sqlite_sequence`），其中 `mindmap_topic_index`、`mindmap_ai_messages`、`mindmap_crdt_updates` 根本不需要禁止复用已删最大 ID，用普通 `INTEGER PRIMARY KEY` 即可。
- **二进制存 Base64 TEXT**：`mindmap_crdt_updates.update_b64` 与 `mindmap_live_parts.payload` 白白放大 33% 体积且无法直接二进制切片。
- **JSON 列命名不一且阻碍查询**：`selected_json`/`viewport_json`/`mentions_json` 带 `_json` 后缀，而 `document`/`payload`/`space_order` 同为 JSON 却不带；更关键的是 `mentions_json` 把 `@提及` 塞进 JSON 数组，导致无法高效查询“所有 @我的未读评论”！
- **缺关键冗余汇总列**：`mindmap_crdt_updates` 缺 `byte_size`（迫使窗口函数反复算 `octet_length`）；`mindmaps` 缺 `content_bytes`、`topic_count`、`content_hash`（无法跳过无文本变动的索引重建）。

#### 不足 7：多态外键与约束退化
- `share_invites (type, resource_id)` 与 `direct_invites (type, resource_id)` 使用多态列，失去数据库级外键级联保障；
- `0019`–`0025` 迁移缺失大量 `CHECK` 约束（详见第二部分 R6），且 `workspace_sidebar_orders` 仅存单一偏好数组，未来新增用户设置将被迫继续无序建单列表。

---

### 4.2 全部 24 张活跃表逐表诊断与演进目标清单

| # | 当前表名 | 行模式 | 核心问题诊断 | 建议目标表名 / 归宿 | 核心改造动作 |
| --- | --- | --- | --- | --- | --- |
| 1 | `mindmaps` | `WITHOUT ROWID` | 17 列上帝表；1 MiB `document` 排第 5 列引发 250x I/O 放大；缺 `created_at`；耦合 5 列公开链接 | `mindmaps`（标准 RowID 表，纯元数据） | 剥离 `document` 至 `content_blobs`/R2，剥离公开链接至 `mindmap_public_links`，补 `created_at_ms`/`content_hash`/`content_bytes` |
| 2 | `mindmap_document_blocks` | `WITHOUT ROWID` | 大块错用 `WITHOUT ROWID`；与模板块重复；无 `created_at` | **合并至 `content_blobs`（Phase 1 迁 R2）** | 全局 SHA-256 压缩去重，淘汰本表 |
| 3 | `mindmap_revisions` | `WITHOUT ROWID` | 1 MiB `document` 排第 4 列；无 FK 到 `mindmaps`；`is_milestone` 缺 `CHECK` | `mindmap_revisions`（标准 RowID 表） | 正文外置 `content_hash` 引用；补 FK `ON DELETE CASCADE`；保护 `pinned_revision` 不被淘汰 |
| 4 | `mindmap_live_parts` | `WITHOUT ROWID` | 384 KiB Base64 错用 `WITHOUT ROWID`；命名含糊；Agent 写入遗留孤儿 | **Phase 2 迁出至 DO + R2，下线本表** | Phase 0 先把 `room`/`cursor`/`token` 上提至 `mindmaps` 或独立元数据表，避免轮询触碰大载荷表 |
| 5 | `mindmap_crdt_updates` | `AUTOINCREMENT` | 单库写瓶颈；Base64 膨胀 33%；缺 `byte_size` 导致窗口函数全扫；无 FK；双索引冗余 | **Phase 2 迁出至 DO SQLite，下线本表** | Phase 0 补 `byte_size`、去 `AUTOINCREMENT`、降频 prune、清理旧 `room` 孤儿帧 |
| 6 | `mindmap_presence` | `WITHOUT ROWID` | 高频写入打爆单 D1；`updated_at` 唯一用 INTEGER；无 FK；缺 `(actor)` 索引 | **Phase 2 迁入 DO 纯内存态，下线本表** | Phase 0 补 `(actor, mindmap_id)` 索引、降低 prune 频率 |
| 7 | `mindmap_ai_messages` | `AUTOINCREMENT` | 无 FK；`payload` 含大量冗余重复 JSON 结构；`actor` 列名不统一 | `mindmap_ai_messages`（普通 RowID） | 补 FK `ON DELETE CASCADE`；统一 `author_user_id`、`payload_json`、`created_at_ms`；去 `AUTOINCREMENT` |
| 8 | `mindmap_members` | `WITHOUT ROWID` | 列名 `subject` 不统一；缺 `created_at`；`email` 未归一化且缺索引 | `mindmap_members`（保留 `WITHOUT ROWID`） | 统一 `user_id`，拆邮箱至 `users` 表（或强制小写+索引），补 `created_at_ms` |
| 9 | `mindmap_review_threads` | `AUTOINCREMENT` | `author`/`resolved_by` 存 Email；缺 `resolved_at`/`created_at` 索引；`mentions_json` 不可索引 | `mindmap_review_threads` + `mindmap_review_mentions` | 增 `author_user_id`/`resolved_by_user_id`，拆 `@提及` 关系表，补部分索引 |
| 10 | `mindmap_review_replies` | `AUTOINCREMENT` | 同上，`author` 存 Email 且被 Agent 拼接字符串；`mentions_json` 不可索引 | `mindmap_review_replies` | 增 `author_user_id` + `author_type ('user'|'agent')`，`@提及` 归入 `mindmap_review_mentions` |
| 11 | `mindmap_review_reads` | RowID | `user_sub` 与 `members.subject` 不统一；小表反未用 `WITHOUT ROWID` | `mindmap_review_reads`（`WITHOUT ROWID`） | 统一 `user_id`、`last_read_at_ms INTEGER` |
| 12 | `mindmap_topic_index` | `AUTOINCREMENT` | `idx_topic_index_map` 与 `UNIQUE` 100% 冗余；缺 `content_hash` 无法增量更新 | `mindmap_topics`（普通 RowID，供 FTS5 引用） | 删除冗余索引；去 `AUTOINCREMENT`；增 `text_hash` 支持节点级增量 diff |
| 13 | `mindmap_topic_fts` | FTS5 虚表 | `mindmap_id UNINDEXED` 引发全库删除扫描；`unicode61` 不支持中文子串 | `mindmap_topic_fts`（External Content + `trigram`） | 绑定 `content='mindmap_topics', content_rowid='id'`，按 `rowid` O(K) 删除，消除 `LIKE` |
| 14 | `mindmap_cross_links` | RowID | 列名缩写为 `source_map_id`/`target_map_id`；`target_map_id` 无清理；小表未用 `WITHOUT ROWID` | `mindmap_links`（`WITHOUT ROWID`） | 统一 `source_mindmap_id`/`target_mindmap_id`；目标删图时异步标记或清理断链 |
| 15 | `workspaces` | `WITHOUT ROWID` | `owner` 列名不统一；缺 `updated_at` | `workspaces`（`WITHOUT ROWID`） | 统一 `owner_user_id`、`created_at_ms`、`updated_at_ms` |
| 16 | `workspace_members` | `WITHOUT ROWID` | `subject` 列名不统一；缺 `created_at`；`email` 未归一化且缺索引 | `workspace_members`（`WITHOUT ROWID`） | 统一 `user_id`、补 `created_at_ms`、邮箱归口 `users` |
| 17 | `workspace_templates` | `WITHOUT ROWID` | 1 MiB `document` 错用 `WITHOUT ROWID` 且在 `created_at` 之前；缺 `created_by_user_id` | `workspace_templates`（标准 RowID） | 改 `content_hash` 引用 `content_blobs`/R2；补 `created_by_user_id`、`updated_at_ms` |
| 18 | `workspace_template_blocks` | `WITHOUT ROWID` | 与 `mindmap_document_blocks` 完全重复 | **合并至 `content_blobs`/R2，下线本表** | 消除模板创建与使用时的块拷贝 |
| 19 | `workspace_sidebar_orders` | `WITHOUT ROWID` | 以 `workspace_` 开头实际是用户级配置；仅能存单一字段；缺 `updated_at` | `user_preferences`（`WITHOUT ROWID`） | 统一 `user_id`、可扩展 `sidebar_order_json` 及其他用户偏好、`updated_at_ms` |
| 20 | `share_invites` | `WITHOUT ROWID` | 同表混用 TEXT/INTEGER 时间；多态外键无级联；无 TTL 清理 | `invite_links`（统一规范） | 统一 `created_by_user_id`、全 `*_at_ms INTEGER`；可按资源拆表或加显式可空 FK + `CHECK`；加 Cron TTL |
| 21 | `direct_invites` | `WITHOUT ROWID` | 同表混用 TEXT/INTEGER 时间；多态外键；`inviter_subject` 不统一；无 TTL 清理 | `direct_invites`（统一规范） | 统一 `inviter_user_id`、全 `*_at_ms INTEGER`、`invitee_email` 强制小写 `CHECK`；加 Cron TTL |
| 22 | `ai_usage_daily` | `WITHOUT ROWID` | 表名与语义严重漂移（混存月度 `search:tavily` 与每日 `sub:*`）；字符串拼接 `bucket_key`；无清理 | `quota_counters`（`WITHOUT ROWID`） | 拆解为 `(scope_type, scope_id, metric, window_type, window_key)`，显式隔离配额域并定期清理 |
| 23 | `api_tokens` | RowID | `user_sub`/`user_email` 不统一；`revoked_at` 用 TEXT 与 `share_invites` 冲突；缺 `scope`/`token_hash` 约束；每次读都同步写 `last_used_at` | `user_api_tokens`（`WITHOUT ROWID`） | 统一 `user_id`、全 `*_at_ms INTEGER`、补 `CHECK` 约束、5 分钟写节流 |
| 24 | `account_entitlements` | RowID | 无 `users` 主表；`mcp_enabled`/`ai_daily_limit` 缺 `CHECK`；运行时完全未执行 | `user_entitlements`（`WITHOUT ROWID`）+ 新增 `users` 表 | 统一 `user_id`、`updated_at_ms`、补 `CHECK`、在 `ai.ts` 与 `agent-api.ts` 强制生效 |

---

## 第五部分：Loomind 数据库 Schema v2 设计与命名治理规范（持续优化基准）

后续所有新表、新字段与渐进重构统一遵循以下 **7 条硬规范**：

### 5.1 命名规范
1. **表名**：全部 `snake_case` 复数名词，按清晰领域前缀归组：
   - 用户与账户域：`users`、`user_entitlements`、`user_api_tokens`、`user_preferences`、`quota_counters`
   - 工作空间域：`workspaces`、`workspace_members`、`workspace_templates`
   - 导图与知识域：`mindmaps`、`mindmap_revisions`、`mindmap_members`、`mindmap_public_links`、`mindmap_review_threads`、`mindmap_review_replies`、`mindmap_review_reads`、`mindmap_review_mentions`、`mindmap_ai_messages`、`mindmap_topics`、`mindmap_topic_fts`、`mindmap_links`
   - 共享基础设施域：`content_blobs`、`invite_links`、`direct_invites`、`idempotency_keys`
2. **索引名**：全库唯一风格：
   - 普通/覆盖/部分索引：`idx_<table>_<columns_or_purpose>`（如 `idx_mindmaps_owner_active`）
   - 唯一索引：`uq_<table>_<columns_or_purpose>`（如 `uq_direct_invites_pending`）
3. **核心外键与通用列名统一词典（禁止造新同义词！）**：
   - 任意指向用户的外键：统一使用 `user_id`（有角色语义时用 `<role>_user_id`，如 `owner_user_id`、`created_by_user_id`、`author_user_id`、`deleted_by_user_id`、`inviter_user_id`），**严禁再出现 `subject`、`user_sub`、`actor`、`owner`、`saved_by`、`author`(存邮箱)**。
   - 任意指向导图的外键：统一 `mindmap_id`（有方向时用 `source_mindmap_id`、`target_mindmap_id`，禁止缩写作 `map_id`）。
   - 任意指向工作空间的外键：统一 `workspace_id`。
   - **时间戳全库统一 `INTEGER` UTC Unix 毫秒**，列名强制带 `_at_ms`（如 `created_at_ms`, `updated_at_ms`, `deleted_at_ms`, `expires_at_ms`, `revoked_at_ms`, `resolved_at_ms`, `last_used_at_ms`），默认值统一用 `(CAST(unixepoch('subsec') * 1000 AS INTEGER))`。
   - **布尔列**：统一 `INTEGER NOT NULL DEFAULT 0 CHECK (<col> IN (0, 1))`，命名以 `is_` 或 `can_` / `has_` 开头（如 `is_milestone`, `can_viewers_comment`, `is_notes_hidden`）。
   - **JSON 列**：仅用于真正无查询/索引需求的展示元数据，列名强制带 `_json` 后缀且附 `CHECK (<col> IS NULL OR json_valid(<col>))`；任何需要按成员过滤的集合（如 `@提及`）必须拆出关系表。
   - **哈希/大小列**：统一 `sha256` / `content_hash`（`CHECK (length(...) = 64)`）、`byte_size`（`INTEGER NOT NULL CHECK (byte_size >= 0)`）。

### 5.2 SQLite / D1 物理存储红线
1. **`WITHOUT ROWID` 准入红线**：仅允许用于**单行平均 < 256 字节、无大文本/BLOB、且主键查询占主导**的小型关系/KV 表（如 `workspace_members`、`mindmap_members`、`quota_counters`、`mindmap_review_reads`、`mindmap_links`、`user_entitlements`）。**所有含大文本、JSON 快照或 BLOB 的表一律禁止 `WITHOUT ROWID`**！
2. **列序红线**：任何表若必须内联可变长文本/BLOB 列，**大列必须放在表定义的最末尾**，且禁止后续用 `ALTER TABLE ADD COLUMN` 在大列之后追加热查询元数据列。
3. **`AUTOINCREMENT` 禁令**：除非业务严格要求永不复用已删除的最大整数 ID，否则一律使用 `INTEGER PRIMARY KEY`（避免全局 `sqlite_sequence` 写放大）。
4. **查询计划门禁**：所有新增或修改的高频 SQL 必须在本地 D1 执行 `EXPLAIN QUERY PLAN` 审查——**严禁出现 `SCAN TABLE`（除非极小配置表）、禁止无索引 `TEMP B-TREE FOR ORDER BY`、禁止 FTS5 按 `UNINDEXED` 列过滤**。

### 5.3 核心目标 Schema v2 参考 DDL（节选关键重构表）

```sql
-- 1. 新增用户主表：统一身份、归一化邮箱与展示信息
CREATE TABLE users (
  id TEXT NOT NULL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  display_name TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
) WITHOUT ROWID;

-- 2. 统一内容寻址存储索引（Phase 0 存 D1 压缩 BLOB，Phase 1 载荷迁 R2 仅留指针）
CREATE TABLE content_blobs (
  sha256 TEXT NOT NULL PRIMARY KEY CHECK (length(sha256) = 64),
  encoding TEXT NOT NULL CHECK (encoding IN ('raw', 'gzip', 'zstd')),
  storage_backend TEXT NOT NULL CHECK (storage_backend IN ('d1', 'r2')),
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0),
  r2_key TEXT,
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  payload BLOB -- 严格置于末列；迁 R2 后为 NULL
);

-- 3. 瘦身后的核心导图元数据表（单行 ~250B，彻底告别 1 MiB 溢出页）
CREATE TABLE mindmaps (
  id TEXT NOT NULL PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  content_hash TEXT NOT NULL REFERENCES content_blobs(sha256),
  content_bytes INTEGER NOT NULL CHECK (content_bytes >= 0),
  text_index_hash TEXT,
  save_token TEXT,
  live_room_id TEXT,
  live_cursor INTEGER NOT NULL DEFAULT 0 CHECK (live_cursor >= 0),
  can_viewers_comment INTEGER NOT NULL DEFAULT 0 CHECK (can_viewers_comment IN (0, 1)),
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  deleted_at_ms INTEGER,
  deleted_by_user_id TEXT REFERENCES users(id)
);

CREATE INDEX idx_mindmaps_owner_active
  ON mindmaps (owner_user_id, updated_at_ms DESC, id, title, revision, workspace_id)
  WHERE deleted_at_ms IS NULL;

CREATE INDEX idx_mindmaps_workspace_active
  ON mindmaps (workspace_id, updated_at_ms DESC, id, title, revision, owner_user_id)
  WHERE workspace_id IS NOT NULL AND deleted_at_ms IS NULL;

CREATE INDEX idx_mindmaps_owner_trashed
  ON mindmaps (owner_user_id, deleted_at_ms DESC, id)
  WHERE deleted_at_ms IS NOT NULL;

-- 4. 独立 1:N 公开分享表（支持一图多外链 + 保护固定历史版本 + 强密码哈希）
CREATE TABLE mindmap_public_links (
  id TEXT NOT NULL PRIMARY KEY,
  mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL UNIQUE,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  password_hash TEXT, -- 格式: pbkdf2_sha256$<iters>$<salt>$<hash>
  is_notes_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_notes_hidden IN (0, 1)),
  pinned_revision INTEGER CHECK (pinned_revision IS NULL OR pinned_revision > 0),
  expires_at_ms INTEGER,
  revoked_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX idx_mindmap_public_links_map
  ON mindmap_public_links (mindmap_id, revoked_at_ms);

CREATE INDEX idx_mindmap_public_links_pinned
  ON mindmap_public_links (mindmap_id, pinned_revision)
  WHERE pinned_revision IS NOT NULL AND revoked_at_ms IS NULL;

-- 5. 语义清晰的通用配额表（替代被滥用的 ai_usage_daily）
CREATE TABLE quota_counters (
  scope_type TEXT NOT NULL CHECK (scope_type IN ('user', 'workspace', 'global')),
  scope_id TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('ai_pro', 'search_tavily')),
  window_type TEXT NOT NULL CHECK (window_type IN ('day_utc', 'month_utc')),
  window_key TEXT NOT NULL, -- 'YYYY-MM-DD' 或 'YYYY-MM'
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  updated_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  PRIMARY KEY (scope_type, scope_id, metric, window_type, window_key)
) WITHOUT ROWID;

-- 6. 关系化 @提及通知表（替代不可索引的 mentions_json，支持毫秒级收件箱查询）
CREATE TABLE mindmap_review_mentions (
  mentioned_email TEXT NOT NULL CHECK (mentioned_email = lower(mentioned_email)),
  source_type TEXT NOT NULL CHECK (source_type IN ('thread', 'reply')),
  source_id INTEGER NOT NULL CHECK (source_id > 0),
  mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  thread_id INTEGER NOT NULL REFERENCES mindmap_review_threads(id) ON DELETE CASCADE,
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  PRIMARY KEY (mentioned_email, source_type, source_id)
) WITHOUT ROWID;

CREATE INDEX idx_mindmap_review_mentions_inbox
  ON mindmap_review_mentions (mentioned_email, created_at_ms DESC);

-- 7. External Content FTS5（消除 O(N_global) 全库删除扫描与 LIKE 回退）
CREATE TABLE mindmap_topics (
  id INTEGER PRIMARY KEY,
  mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  sheet_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  text_hash TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  UNIQUE (mindmap_id, sheet_id, topic_id)
);

CREATE VIRTUAL TABLE mindmap_topic_fts USING fts5(
  title,
  body,
  content='mindmap_topics',
  content_rowid='id',
  tokenize='trigram'
);
```

### 5.4 在线零停机表/字段重命名 SOP（Expand → Dual-Write → Backfill → Switch → Contract）

鉴于生产环境通过 GitHub Actions 自动执行 D1 迁移与 Worker 部署，严禁在单次 PR 中直接 `ALTER TABLE RENAME` 或 `DROP COLUMN` 仍在被旧 Worker 读取的表/列。所有命名与结构治理均按以下 5 步拆分为独立可回滚 PR：

1. **Expand（扩展）**：只新增新表、新列（可空或带默认值）及新索引，旧 Worker 100% 兼容；
2. **Dual-Write（双写）**：新 Worker 写入时同时维护新旧结构，读路径仍优先读旧（或带开关回退）；
3. **Backfill & Verify（回填与对账）**：通过分批幂等回填脚本/Cron 迁移历史数据，并对比新旧行数与哈希一致率达到 100%；
4. **Switch（切读与停旧写）**：读路径切换至新表/新列，观测 7 天无回滚风险且确认旧版本 Worker 已全部退役；
5. **Contract（收缩）**：独立 PR 删除旧冗余索引、旧列与旧表，并提前记录 D1 Time Travel bookmark。

---

## 第六部分：验证基准与持续治理门禁建议

在推进 Phase 0–Phase 3 的每个 PR 时，建议补齐以下可复现验证基准（延续 [COLLAB_POLL_PERFORMANCE.md](./COLLAB_POLL_PERFORMANCE.md) 与 [ENGINEERING_VALIDATION.md](./ENGINEERING_VALIDATION.md) 的严谨实测传统）：

1. **SQL 计划回归测试**：在 `apps/web/test/` 新增 `db-query-plan.test.ts`，在本地 D1 对全部核心热路径查询运行 `EXPLAIN QUERY PLAN`，断言不存在非预期 `SCAN` 与大表回表；
2. **规模化压测基准**：构造 **1,000 张导图（含 1 MiB 大图）+ 100,000 条节点索引 + 50 并发房间** 的本地基准，实测对比优化前后的：
   - `GET /api/mindmaps`、`GET /api/mindmaps/:id/revisions` p50/p95 延迟与 D1 `rows_read`；
   - `PUT /api/mindmaps/:id`（含知识索引同步）p95 延迟与 `rows_read` / `rows_written`；
   - `GET /api/knowledge/search` 中文与英文查询 p95 延迟与 `rows_read`；
   - 协作端到端同步延迟与单房间/多房间吞吐；
3. **可靠性混沌测试**：覆盖软删除后所有分享/移动/模板路由返回 404、`public_pinned_revision` 历经 25 次编辑后仍可读原版、Agent API 连续写 25 次不泄漏历史与分块、FTS5 索引损坏后 Cron 自动修复、R2 逻辑备份单图恢复演练。
