# 本地 Agent 与决策审阅

Agent 负责读材料、组织导图、提出变更。你负责查看原文、决定哪些修改落盘，最后从同一版本导出决策材料。Loomind 在本机运行，不要求登录、Worker、云数据库或模型密钥；调用模型和联网研究由你的 Agent 决定。

## 1. 准备一个独立文件

在仓库根目录使用项目约定的 Node.js 和 pnpm 12.21.0：

```sh
pnpm install --frozen-lockfile
node apps/web/scripts/build-local-agent.mjs
```

产物是 `dist/loomind-agent/loomind-mcp.mjs`。可以把**这一个文件**复制到固定位置。运行时只需要 Node.js（22.13+ 的 22.x、24.x 或 26.x），不依赖仓库、`node_modules` 或 Web 服务。某些 Node 版本会在 stderr 打印 SQLite 实验性特性提醒，stdout 仅用于 MCP 消息。更新版本时请停掉旧进程再替换脚本。

## 2. 让 Agent 连接目录

以 Windows PowerShell 为例，在最终放置脚本的位置生成配置。选择专用的本地目录，先用测试材料试跑。

```powershell
$server = (Resolve-Path -LiteralPath '.\dist\loomind-agent\loomind-mcp.mjs').Path
$maps = Join-Path $HOME 'Loomind 决策图'
node $server config --dir $maps
```

`config` 只向终端打印 JSON，不更改客户端或启动服务器。将输出中的 `loomind` 项合并到客户端的 `mcpServers` 配置并重新加载。若使用支持 TOML 的 Codex 客户端，可将输出的命令和参数对应填入以下配置（示例路径需替换，见 [OpenAI 官方 MCP 配置说明](https://developers.openai.com/codex/mcp/)）：

```toml
[mcp_servers.loomind]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\Tools\loomind-mcp.mjs', '--dir', 'C:\Data\Loomind 决策图', '--mode', 'review']
```

macOS/Linux 同样使用 `node /absolute/path/loomind-mcp.mjs config --dir "$HOME/Loomind"`。客户端和浏览器应在同一台机器上；容器、SSH 或远程 Agent 的 `127.0.0.1` 可能不是你的电脑。**不要在 MCP 服务参数中加入 `review` 子命令。** 默认启动方式是 stdio，由客户端管理进程。

## 3. 在自己的终端审阅

```powershell
node $server review --dir $maps
```

在自己的浏览器打开终端显示的完整私密链接，保持终端运行。地址只监听本机 `127.0.0.1` 的随机端口，链接包含本次会话的审阅凭据。不要把链接、终端截图或浏览器会话交给 Agent。按 `Ctrl+C` 停止审阅服务，重启时使用新链接。待审提案和已写入的历史不会随进程关闭而消失。

可以将已有的原生 `*.loomind.json` 备份复制到目录的顶层，或让 Agent 创建全新草稿。中文和文件名内部的空格受支持；不递归、不跟随文件链接。无效文件会显示读取失败，不会被当作空白导图写回。请勿将会自动上传的共享目录用于敏感材料。

### 可直接给 Agent 的示例

> 以下是演示材料，不是实际采购数据。询价单第 2 项原文：“本批次试点采购金额预计为 80 万元。” 续约方案预估 95 万元，尚未收到书面报价。请用 Loomind 创建《下一季度采购决策》草稿，按目标、续约、试点、待确认分支组织。读取草稿，给试点分支新增一项“核实交付周期”的待办，并另提一项变更为试点分支附上询价单的原文和位置。不要为续约方案编造引用。提交提案后展示导图、告诉我提案编号，并等待我亲自审阅。不要运行审阅服务或代我批准。

1. 在审阅页点 **刷新**，在顶部选择对应的待审提案。切换「当前版本 / 拟议版本」查看差异；可平移、缩放或用「大纲」搜索。虚线框标出受影响的节点，感叹号提示复核或依据缺口。
2. 点节点查看原文、出处、位置和依据状态。勾选或取消勾选变更会重新生成拟议图。**采纳 N 项** 只写入所选操作，其余拒绝；**全部拒绝** 不修改导图。一个操作可以包含整棵新增子树，若需分别决定，请让 Agent 拆成独立操作。
3. 确认后打开已保存的导图，对照实际材料再点 **标记为已核对**。这会记录一个新版本。节点内容、引用或相关上下文变化后会提示复核。只有标注需依据的节点计入覆盖统计；引用和人工标记都不是自动事实核查，也不会监控外部资料变化。
4. **下载交付包** 始终针对已保存版本。ZIP 内有整份 `decision.loomind.json`、当前工作表的 `decision-memo.md`、`evidence.json` 和 `decision.pptx`。Memo、依据报告、PPTX 备注使用相同的快照指纹。离线预览及导出不下载远程图片，依赖浏览器栅格化的部分图像可能省略；请检查报告和最终幻灯片。
5. 若需撤销，在已保存的导图上点 **恢复上版**。仅当当前文件仍匹配最近写入时可用；会恢复整份文档并产生新版本，不会将版本号倒退。

审阅后再告诉 Agent：

> 请调用 `loomind_review_status` 查刚才的提案，说明实际采纳了哪些项。重新读取导图，检查试点来源状态，再用 `loomind_export_brief` 生成中文决策备忘录。不要根据原提案猜测已保存内容。

## 工具与写入约束

| 工具 | 本地行为 |
| --- | --- |
| `loomind_list_maps` | 列出目录内的导图、版本及无法读取的文件。使用返回的 ID，不传文件路径。 |
| `loomind_create_map` | 立即创建一个新文件，不覆盖已有导图。支持 `title`、`outlineMarkdown` 和 `structure`。 |
| `loomind_read_map` | 返回 `version`、工作表、稳定节点 ID、精简大纲、依据统计。可选 `sheetId`、`focusTopicId` 查看完整备注和引用；`includeDocument: true` 获取去掉内嵌图片字节的文档，不可将其当作完整备份。 |
| `loomind_search_knowledge` | 在导图名称与各工作表的 Markdown 中查找文本；不联网检索。 |
| `loomind_show_map` | 展示只读导图和依据，可传 `reviewId` 对比提案或 `focusTopicId` 定位节点。 |
| `loomind_propose_changes` | 用 `mapId`、最近读取的 `baseVersion`、可选 `sheetId` 和 `ops` 暂存提案。重复提交同一待审内容会返回同一 ID。 |
| `loomind_review_status` | 根据 `reviewId` 返回 `pending`、`prepared`、`applied`、`rejected` 或 `stale`。仅 `applied` 表示写入成功，`selected` 为实际采纳的从 0 开始的索引；之后仍可能发生新编辑。 |
| `loomind_export_brief` | 使用已保存的工作表编译 `decision-memo`、`prd` 或 `meeting-minutes`。中文请传 `locale: "zh"`。 |

一份提案最多 24 项，均以同一份已保存的文档为基准。示例参数（替换尖括号内容）：

```json
{
  "mapId": "<id>",
  "baseVersion": "<version>",
  "sheetId": "<sheetId>",
  "ops": [
    { "kind": "addChildren", "targetTopicId": "<试点节点 ID>", "items": [{ "title": "核实交付周期", "task": "todo" }] },
    { "kind": "setProvenance", "targetTopicId": "<试点节点 ID>", "origin": "source", "citations": [
      { "id": "quote-2", "sourceKind": "text", "sourceName": "询价单", "locator": "第 2 项", "quote": "本批次试点采购金额预计为 80 万元。" }
    ] }
  ]
}
```

`setProvenance` **替换**该节点的全部引用，而不是追加；请先读原引用。还支持 `setTitle`、`setNote`、`setProperties`、`setSummary`、`setBoundary`、`setStyle`、`setBranchStructure`、`setImage` 和 `arrangeRootBranches`。目标必须是已经存在的节点；修改新节点时请先完成上一轮审阅再读回 ID。同一目标同类编辑应合并，`addChildren` 除外。无效参数、会被截断的内容、版本冲突和缺失目标都应重新检查，不能把失败当成部分成功。

## 模式、边界与恢复

- **默认 `review`**：Agent 能创建新草稿、提交提案，不能通过 MCP 批准、标记已核对、恢复或覆盖现有文件。**`--mode read-only`** 对已有目录只提供查询、预览和导出，不创建草稿或提案。
- **从旧版迁移**：本地 `loomind_apply_commands` 只在显式 `--mode direct` 下可见，仍需 `baseVersion`。此模式跳过人工批准，仅用于你信任的自动化。可用 `LOOMIND_MCP_MODE` 配置默认值，命令行优先。`revision` 是显示用的数字，**不要**将其代替包含内容摘要的 `version`。
- **本地与云端**：显式 `--dir` 一定选本地。未传时，如配置了 `LOOMIND_API_URL` 和 `LOOMIND_API_TOKEN` 则走原有远端 SDK，只配置其中之一会报错；远端没有本页的本机审批保护。没有远端配置时目录取 `LOOMIND_LOCAL_DIR` 或当前目录的 `.loomind-maps`。推荐所有客户端使用同一个绝对 `--dir`。
- **展示与权限分离**：声明 [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) 能力的宿主可从 `ui://loomind/decision-review.html` 加载交互式只读界面。其他宿主获得文本和只读 `previewUrl`（进程内最多 8 个快照，最长 15 分钟，stdio 退出即失效）。`--no-preview` 禁用此临时 HTTP 链接。两种预览都不能批准；需要新快照时再次调用 `loomind_show_map`。
- **不是操作系统沙箱**：审阅权限隔离仅覆盖 MCP 接口。不要给不受信任的 Agent 同一目录的直接文件写权限、执行任意命令的权限或你的审阅链接。有本机 shell 权限的程序可以自行启动其他进程。传给 Agent 的内容也可能进入其模型服务。只读链接可展示整张工作表和引用，请按敏感材料保管。
- **数据位置**：原生文件在目录顶层，提案、决策记录和写入前后的副本在 `.loomind/reviews.sqlite`，均未加密。停掉相关进程后备份整个目录，包含隐藏目录；历史会占用额外空间。不要将审阅数据库、私密资料或链接提交到仓库。
- **冲突与中断**：确认时复查版本，落盘后回读校验。独立外部编辑器不参与本地写入锁，请不要同时保存。遇到 `stale` 请拒绝旧提案，重新读取并提交。若显示 `prepared`，请核对先前选中的确切内容，再继续写入或拒绝；若文件已经写入，回读会识别该版本。恢复上版不是任意历史浏览或外部文件恢复工具。

## 开发验证

```sh
pnpm --filter @loomind/core build
pnpm --filter @loomind/ai build
node --test scripts/loomind-mcp.test.mjs
node --test scripts/loomind-agent/browser.test.mjs
```

MCP 测试会重新构建单文件，在仓库外启动独立 stdio 和审阅进程，检查提案状态、原生文件及 PPTX 内的快照指纹。最后一行是手动浏览器测试，需已安装 Playwright 的 Chromium、WebKit，并为并行工作树分配独立的 `LOOMIND_PORT_OFFSET`。它使用本机随机端口和沙箱 iframe 测试 Apps 消息，不代表任何特定客户端已启用内嵌 UI。

仓库开发入口 `node scripts/loomind-mcp.mjs` 继续使用已构建的 SDK；如只构建了 core 和 AI，仓库入口的下载包不会包含 PPTX。建议日常使用上面的单文件产物。
