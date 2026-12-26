# 在其他项目中使用 Loomind

按需要选择，不必复制 `apps/web` 或部署 Cloudflare Worker：

| 需要什么 | 使用哪个包 |
| --- | --- |
| 创建和修改导图、布局、模板、Markdown / OPML / XMind 导入导出、生成 SVG | `@loomind/core`。不需要 React、DOM 或后端 |
| 解析 AI 事件流、把响应应用到导图 | `@loomind/ai`，依赖 `core`。真实模型和鉴权由宿主服务提供 |
| 把可交互的导图编辑器嵌进页面 | `@loomind/editor`，依赖前两个包，宿主使用 React 19 和 React DOM 19 |

## 从 npm 安装

首次公开发布并启用每日工作流后，只需要安装你直接使用的包：

```sh
npm install @loomind/core@daily
# React 项目：如果也像下例一样直接导入 core，请同时列出 core
npm install @loomind/editor@daily @loomind/core@daily react@^19 react-dom@^19
```

`daily` 是北京时间每天构建的预发布标签，不覆盖稳定版 `latest`。三包锁定同一天的精确依赖版本；要可复现地升级，可指定已发布的完整版本并提交宿主 lockfile。工作流不会改动宿主项目，也不会自动升级已安装的依赖。首次授权和停发步骤见[发布说明](../packages/AGENTS.md)。

## 本地打包和安装

在 Loomind 仓库根目录，使用 Node.js 22.13+（22 系列）或 Node.js 24 / 26，以及 pnpm 12.21.0 运行：

```sh
pnpm install --frozen-lockfile
pnpm run pack:packages
```

`dist/packages/` 会生成三个带版本号的 `.tgz`，内含编译后的 ESM、TypeScript 类型声明，编辑器还包含预编译 CSS。此命令只打包，不上传到 registry。仓库开发仍直接使用源码，不必先构建。已有锁定依赖时也可运行 `node --run pack:packages`；两种入口都由 **pnpm pack** 转换 `workspace:*` 依赖和发布入口，不要用 `npm pack` 替代。

把所需的 `.tgz` 复制到目标项目的 `vendor/` 目录。以下是 `0.1.0` 的安装示例；用本地产物时，在**同一条命令**中指定所有需要的 Loomind 包，避免 npm 去 registry 查找尚未发布的内部依赖。

```sh
# 只需要引擎
npm install ./vendor/loomind-core-0.1.0.tgz

# 需要完整编辑器（宿主已经使用 React 19 / React DOM 19）
npm install ./vendor/loomind-core-0.1.0.tgz ./vendor/loomind-ai-0.1.0.tgz ./vendor/loomind-editor-0.1.0.tgz
```

如果只需要 AI，安装 `core` 和 `ai` 即可。将所引用的 tarball 和目标项目的 lockfile 一起交给 CI；更新版本时一起更换。网站内部的 `@mindmap/*` 是本地 workspace 别名，不是 npm 包名。

## 示例一：Markdown 转 SVG，不加载编辑器

```ts
import { importFromMarkdown, serializeToSvg } from "@loomind/core";

const doc = importFromMarkdown("# 项目计划\n- 需求\n- 验收");
const svg = serializeToSvg(doc);
```

`@loomind/core` 导出 `THEME_PRESETS`，7 种视觉骨架各有一张预设卡，可独立搭配 15 种配色。`getTemplate("year-journal").create()`、`getTemplate("trail-notes").create()` 和 `getTemplate("night-sky").create()` 共用「轻彩插画」骨架；`poster-workshop` 使用「版画海报」骨架。「轻彩插画」沿用 `illustrated-journal` ID，`getSkeletonInfo(id, locale).keywords` 中的旧名可用于搜索。

用 `createThemeCommand(doc, sheetId, JOURNAL_THEME)` 构造命令，再交给编辑器或同步适配器。多画布默认只修改目标画布，传入第四个参数 `"all"` 才同时更新文档默认主题和已有的画布覆盖，一次撤销即可恢复。底层 `{ type: "theme/set", patch }` 不指定 `sheetId` 时仍修改文档默认主题。读取画布的实际主题请使用 `applyThemePatch(doc.theme, sheet.theme)`：显式切换配色时清空旧的主题底色与分支色，切换骨架时清空旧的主题级节点样式；同一补丁中提供的新样式以及节点自身的样式保留。

`illustrated-journal` 共享 `THEME_ILLUSTRATION_IDS` 中的 1,133 张本地矢量插画：36 张原有手绘和 1,097 张从 [Microsoft Fluent Emoji Flat](https://icon-sets.iconify.design/fluent-emoji-flat/) 筛选的素材。`getIllustrationCategories(locale)` 返回 9 个分类的 ID 和名称，`searchIllustrations(query, category?)` 支持 10 种语言的名称、关键词和 Emoji，空查询返回全部或该分类的所有素材。`getIllustrationLabel(id, locale)` 返回本地化名称，`themeIllustrationSrc(id, central)` 返回适合中心或分支的 SVG 数据地址。编辑器每次展示 48 张。

`suggestIllustration(topic, branchIndex)` 为中心（不传下标）和一级分支选图。下标只用于区分节点层级，不决定配图。标题会匹配多语言名称、同义词和低歧义的素材关键词，明确题材优先于“计划”等泛词。例如“每周课表”匹配日历，“四周有氧进阶”匹配跑步者。标题不明确时参考生成提示、副标题、标签和直接子节点的共同题材。仍无匹配时，中心使用手账封面，分支按标题稳定选择文具装饰。`getIllustrationSuggestions(topic, branchIndex)` 还返回 `isFallback` 标识及 `related` 候选，`suggested` 与单图接口一致。重排分支或改配色不会使插画按位置轮换。

生成任意风格的导图时，模型可以在同一次响应里用 `illustrationHint` 提供单个 Emoji。`@loomind/ai` 通过 `illustrationFromEmoji(value)` 将其转换为已知的本地素材 ID，再存入 `MindmapTopic.illustrationHint`；未知值和深层提示会被忽略。提示不会改变主题，切换到「轻彩插画」后才展示配图。修改标题文字会清除旧提示。编辑时可直接点击画布上的插画，或从格式面板打开插画库，在预览中切换节点；生成过程中也可手选已显示的插画。

用 `{ type: "topic/setIllustration", sheetId, topicId, illustrationId: "coffee" }` 为中心或一级分支指定插画；传 `"none"` 单独隐藏，省略 `illustrationId` 恢复自动。用户图片或贴纸始终优先，自动提示不会覆盖手选或隐藏。`showIllustrations: false` 隐藏插画和纸纹，不删除已指定的素材。备份与 Loomind 的 XMind 扩展仅记录手选和提示 ID，不往 `doc.assets` 写入图片。SVG 内嵌矢量，透明背景导出不带纸纹。编辑器的主题工坊仅在应用时提交，可同时撤销配色和插画更改；本机收藏只保存主题配置，不包含节点或文档内容。

源码仓库在 `pnpm install --frozen-lockfile` 的 `postinstall` 和 `@loomind/core` 构建时运行 `packages/core/scripts/build-illustrations.mjs`，从锁定的 Iconify 与 [Emojibase](https://github.com/milesj/emojibase) 数据包生成本地索引和分块压缩的 SVG。若安装时禁用了脚本，开发前请从根目录运行 `node packages/core/scripts/build-illustrations.mjs`。发布包已包含生成结果和 [第三方许可](../packages/core/ARTWORK-NOTICES.txt)，使用 SDK 不需要另装素材包或访问外部图库。

SDK 的插画匹配、布局和 SVG 导出仍是同步调用，不需要预加载。只有托管 Web 应用的 `webArtworkPlugin` 会把 core 的素材读取和 editor 的就绪状态接到同一个按需加载器。首个带插画的画布、缩略图、主题预览或插画库面板会请求带内容指纹的同源素材，浏览器按构建时生成的摘要校验。同一页面共享请求和已加载的数据，不能据此保证离线冷启动。

加载中或失败时，画布仅在布局时暂时省略插画，不修改导图中的主题、手选插画或提示。文本编辑和完整备份仍可用；应用带插画的主题预览、演说和图形导出要等素材就绪。网络恢复后可原地重试，无需刷新编辑器。

只需文档模型时可从 `@loomind/core/model` 导入；只需语言状态时可从 `@loomind/core/i18n` 导入。需要 CRDT 时再从 `@loomind/core/loro` 导入 `LoroSyncAdapter` 并传给编辑器的 `adapter`；传输、权限和存储仍由宿主负责。使用 Vite 接入 Loro 时，可参考 `apps/web/vite.config.ts` 中的 `loroStreamingWasmPlugin()`（通过流式 `.wasm?url` 加载并配合 `build.target: "esnext"` 与 `optimizeDeps.exclude: ["loro-crdt"]`）；普通编辑器不需要此插件。

## 示例二：嵌入 React 编辑器

```tsx
import { MindmapEditor } from "@loomind/editor";
import "@loomind/editor/styles.css";

export function MapPanel() {
  return (
    <div style={{ height: 600 }}>
      <MindmapEditor locale="zh" />
    </div>
  );
}
```

编辑器在浏览器端使用，容器需要有明确高度。用 `initialDoc` 传入初始文档，用 `onDocumentChange` 接收编辑结果并保存。`initialDoc` 只在挂载时读取；切换到另一份文档时可用文档 ID 作为 React `key`。

PDF 导出遇到中文时，会按需加载包内的 Noto Sans SC TrueType 字体，并将所用字形嵌入 PDF，保留矢量文字与搜索、复制能力。字体随编辑器分发，无需配置外部字体服务；宿主构建时需要保留并处理代码中的相对 `new URL(..., import.meta.url)` 字体资源引用（Vite 默认支持）。

画布上的主题富文本编辑器按需加载。等待下载时即可输入；若尚未操作输入框，模块就绪后会自动切换到富文本。若已在输入框内打字、选词或移动光标，本次编辑保持纯文本，避免切换时丢失输入或选区。模块下载失败时也可继续编辑。纯文本模式显示“仅可编辑纯文本”，沿用大纲的文本更新逻辑保留已有格式。按 Enter 或移开焦点提交、Shift+Enter 换行、Esc 取消。下次编辑时使用已加载的富文本模块或重试下载。该机制不提供离线启动或云端同步能力。

可选的 `warnOnUncommittedEdits` 默认为 `false`。开启后，主题标题、批注、大纲标题和备注、页签名称有尚未提交的修改时，编辑器请求浏览器在刷新或关闭页面前确认。选择留下不会强制提交；还原内容、取消或提交后解除提示。它不负责保存、拦截应用内路由或保护已提交但仍在写入的文档。浏览器不一定显示提示，尤其是在移动设备上强制关闭应用时。

宿主不必安装 Tailwind：分发的 CSS 包含编辑器用到的工具类以及限定在 `.lm-editor-theme` 容器作用域内的基础样式重置（不注入全局 Preflight），不会覆盖宿主页面的全局样式。Loomind 的语言设置仍是页面级的，会同步 `<html lang>`，不是每个编辑器实例独立的设置。

`daily` 首次发布后可以直接运行[完整示例](../examples/embedded-editor/main.tsx)，双击修改节点，下方的 Markdown 会同步更新。首次发布前，用下方的「验证产物」命令运行同一个示例的本地 tarball 检查。

```sh
cd examples/embedded-editor
npm install
npm run dev
```

## 可选：连接自己的 AI 服务

### 可追溯资料任务与决策简报

普通生成、编辑和 Pitch 请求可用 `prepareSourcePassages` 预览实际的 `sourcePassages`。它规范化前 24 个候选，重复 ID 会报错；若序列化后超过 24,000 字符则在首尾之间均匀取样。直连 `model` 时，显式提供的片段也会进入模型输入。需要保证每个已选片段都进入请求时，请使用下述严格资料任务。

自定义 `AiTransport` 应传入当前请求的原文，并在引用里返回相应 ID。导图预览、提交与提案会从本次片段恢复出处；未提供原文的私有引文会被移除。联网链接需要先通过搜索步骤的 `sources` 发出，链接本身不证明逐字引文。`done.qualitySummary` 可携带实测的修复、裁剪引用、标题长度及约束覆盖计数。若旧端只声明已修复却没有有效摘要，`qualityReport.partial` 为 `true`：兼容字段中的零值或推断分数不能当成实测值。

普通 AI 接入保持兼容。需要固定资料范围时，宿主可为 `InitialAiPayload` 提供 `sourceTask` 和 `sourcePassages`，并为 `MindmapEditor` 提供稳定的 `sourceTaskPersistence`（`load/save/clear`）及 `onRequestSourceTask(): Promise<AiSourceTaskSession | null>`。后者负责显示宿主自己的选材界面；保存新任务不会自动替换当前图。按账户和导图隔离本地快照，存储失败必须抛错；切换导图仍以导图 ID 作为 React `key`。

需要跨刷新恢复 AI 采纳现场时，另传稳定的 `proposalRecoveryPersistence: AiProposalRecoveryPersistence`（`load/save/remove`）。编辑器先准备精确命令与 `AiProposalRecoveryRecord`，等待 `save` 完成后重新检查前置条件，再应用同一批命令；保存抛错会阻止采纳。宿主负责持久性、容量、账号/导图隔离和退出清理。Web 宿主强制接入，独立 SDK 宿主省略时仍保持原行为。详见[恢复副本合同](PROPOSAL_RECOVERY.md)。

`mapId` 为冻结简报提供明确的地图身份；`initialDecisionBriefOpen` 可让私有只读审阅者打开即看到简报，不能代替宿主权限检查。可选的同步回调 `getSavedDocumentRevision(document): number | undefined` 在打开或刷新快照时查询已有云版本：仅在整份传入文档与已确认保存的内容一致时返回正安全整数，否则返回 `undefined`；回调不应触发保存或修改文档。未保存编辑不能沿用最新云版本。版本号随冻结 Memo 和 PPTX 完整 Memo 备注导出，之后保存不会改写已冻结快照。

可选的 `onDecisionTaskEvent(event: DecisionTaskEvent)` 只提供任务阶段、随机事件/任务 ID、时间和允许的计数，不带原文与凭据；宿主必须自行实现同意、校验、存储和错误提示。事件回调异常不阻断编辑。`deliverable_completed` 表示生成字节并发起下载，不证明文件保存或被评审者使用。Web 的默认关闭本机实现及指标限制见[试点日志合同](../apps/web/src/sources/README.md)。

资料任务要求提供连接受信任服务端的 `AiTransport`，由服务端执行权限、选材和续跑凭据校验。仅提供 `model` 或 `demo` 的路径不支持该合同，会显式拒绝带 `sourceTask` 的请求。

`@loomind/ai` 导出 `validateSourceTaskInput`、`computeSourceSelectionHash` 与 `SOURCE_TASK_LIMITS`。资料输入最多 24 个已选片段，每段 800 字符，名称 120、定位 80、ID 64；序列化来源区最多 24,000 字符，完整请求最多 128 KiB。超限须重新选材，不能静默切片或丢掉尾部。`sources_only` 禁用联网补证；`sources_plus_web` 才允许联网。任务摘要只是变更检测，服务端仍须验证账户对 `mapId` 的编辑权，并签发、校验绑定用户、导图、范围和摘要的续跑凭据。

`meta`、`clarify`、`outline_draft` 可返回 `sourceTask` receipt。编辑器把凭据保存到宿主的本地快照，后续请求携带 `sourceTaskContinuation`。共享聊天仅保留 `sourceTaskId`，不要上传原始选材快照或凭据。工作表的 `sourceTask` 标记只保存任务 ID、模式与摘要；它用于新客户端恢复检查，不代替服务端授权。缺失或不匹配的本地资料会阻止继续生成，用户需要恢复资料或明确创建新任务。

`TopicProvenance.origin` 表示内容来源。证据核对使用独立的 `evidenceBinding`；可用 `createTopicEvidenceBinding`、`getTopicEvidenceState` 与 `getSheetEvidenceStates` 计算当前状态。修改语义、引文或相关上下文后，旧绑定成为 `stale`。`evidenceRequired` 决定覆盖分母；这不是事实准确率。批量采纳 AI 提案后必须检查 `ApplyAiProposalsReport.outcomes`，不能因为调用返回就把所有提案标为成功；`recoverySnapshots` 用于保留无法自动回滚的冲突现场。

编辑器的“交付决策简报”在进入时调用 `createDeliverableSnapshot`，Memo、Pitch 和备份都读取同一份冻结文档。无 UI 的宿主也可使用 `compileDeliverableSnapshotToBrief` 和 `isDeliverableSnapshotCurrent`。已知云端版本只有确认包含当前文档时才可填写 `cloudRevision`；本地冻结和文件下载均不表示云端保存或公开发布。完整引文会进入 Memo 与 PPTX 备注，分享文件前应确认资料许可。

`PitchSlideV2.sourceCitations` 保存最多 12 条完整规范引文；可见 quote 块的 600 字符限制不改变该原文。`isExcerpt` 为真时应显示节选标记，并提供完整原句查看入口。宿主的公开投影在隐藏私有备注时也须移除 `sourceCitations`。

自动初始请求应在宿主的适配器初始化与首次同步稳定后传入；`onInitialAiRequestConsumed` 可清除宿主持有的请求，避免编辑器重挂载时重播。它表示请求已开始消费，不表示生成或保存成功。

### 配置传输

```tsx
import { createHttpAiTransport, MindmapEditor } from "@loomind/editor";

const transport = createHttpAiTransport("/api/map-ai");

// 和上例一样导入样式，并放在有高度的容器中。
<MindmapEditor aiRuntime={{ tier: "free", config: null, transport }} />;
```

该端点需实现 `@loomind/ai` 的 `AiStreamRequest` / `AiStreamEvent` SSE 协议，不是模型供应商的原始聊天接口。模型密钥留在服务端，服务端自行校验身份、权限和配额；客户端的 `tier` 或 `readOnly` 不是授权机制。登录、云端持久化和多人同步服务不随包分发。

如果编辑器只在本机运行，或用户需要先登录才能使用 AI，可以传入 `aiHandoff`（一个 React 元素），在 AI 面板里提供说明和下一步操作。示例见[独立编辑器](../examples/embedded-editor/main.tsx)。可编辑模式下，该元素取代聊天内容，保留面板开关和移动端高度切换；不加载聊天历史，不发送或排队初始提示，也不显示主题、命令搜索和 Pitch 中需要执行 AI 请求的操作。它优先于 `aiRuntime` 和 `chatPersistence`。宿主负责登录、转存和后续导航。省略该属性或使用只读模式时，保持原有聊天接入方式。

浏览器视口窄于 `48rem` 时，AI 半屏面板与画布共享空间：竖屏时面板在下方，横屏时在左侧。半屏预览暂时收起浮动快捷工具、小地图及其开关，关闭面板后恢复。切换面板高度不会清空输入。手动缩放、平移或用小地图定位后，切换面板高度会保留当前缩放比例和画布中心；选择「适应画布」可按可见区域重新适配。

如果宿主在服务端强制联网检索，可以在 `aiRuntime.config` 和 SSE 的 `meta` 事件中返回 `webSearchRequired: true`。编辑器会显示每次联网的提示，并隐藏跳过搜索的重试选项。

AI 配图完成后，编辑器会下载并解码图片，将不超过 512 KiB 的缩略图写入文档资源，随 `onDocumentChange` 正常保存。跨域图片可通过可选的 `aiRuntime.imageProxyUrlBuilder` 指定宿主自己的鉴权代理（例如 `(url) => "/api/image?url=" + encodeURIComponent(url)`）；代理必须在服务端校验公网 HTTPS 地址、重定向、图片类型和体积。未配置时仅尝试浏览器直接下载。下载或解码失败会显示失败数量和重试入口，不会声称缩略图已保存。自动保存保留原始图片及来源页地址；宿主仍负责使用和存储第三方图片的许可。仅使用无 DOM 的 `@loomind/ai` 时，图片保持外链资源，下载和持久化由宿主实现。

生成导图时，自动布局依据内容关系选择：年代与阶段适合 `timeline`，同维度比较适合 `treeTable`，组成分类适合 `brace`，开放探索可保留 `mindmap`。模型通过 `recommendedStructure` 返回布局，客户端会应用并同步最终意图；缺少有效推荐时使用意图推断作为回退。显式选择优先级为 `steer.structure`、`approvedOutline.structure`、`userIntentHints.structure`、当前请求中的明确布局指令、`clarificationAnswers.structure`、`confirmedIntentSpec.recommendedStructure`。自定义 transport 和直接传入 `model` 都遵循这些选择，自动生成不会覆盖用户确认的布局。

## Pitch 原文与保存

审批后的会议记录通过一次 `topic/insertSubtrees` 写入当前画布的根主题下；条目和任务是普通导图内容，遵循原有共享权限。会议节点的可选 `MindmapTopic.pitchMeeting` 保存 `version: 1`、`recordedAt` 和最多 30 个 `pageHashes`，不写入 `pitchDeck`，不会消耗 128 KiB 文稿配额。`computePitchMeetingPages(sheet, slides)` 按原稿下标返回可见页及其来源的比较指纹，不包含演讲备注或隐藏页。该基准只用于变化提示，不证明记录的真实性；移除会议节点也会移除对应基准。

演示路线、教学揭示和现场缩时只存在于播放会话，不会覆盖原稿或改变 PPTX。可选的 `@loomind/ai` 操作 `directPitchPresentation` 复用 `pitch_outline`，仅发送受众、可见页标题和结构；返回的 `index` 指向输入数组（含隐藏页）的原始位置，`cue` 是待演讲者审阅的 AI 提示，不是证据。请在文稿或受众变化后丢弃旧结果。

Pitch 的 `verifyPitchSlide` / `verifyPitchDeck` 保留经过语义与来源校验的可编辑原文。`computeSlideLayout` 的 `normalizedSlide`、`contentLayout` 和 `headerLayout` 是交付用的展示投影；不要把拟合摘录或派生备注写回原文。HTML 与 PPTX 应使用同一份计算结果。`ComputedBlockRect.sourceIndex` 和卡片等条目的 `sourceIndex` 对应原始数组位置；合法 ID 可以重复，不应用 ID 查找替代原始位置。

`computeDeckSlideStaleness(deck, sheet)` 返回与原始 `deck.slides` 一一对应的状态数组。旧 `computeDeckStaleness` ID 映射保留兼容，重复 ID 按 `deleted > updated > fresh` 汇总。`runPitchSlideOp`、`researchPitchGap` 和 `sheet/updatePitchSlide` 可传 `slideIndex`；省略时仅接受唯一 ID。无效位置不回退到同 ID 的其他页面。

保存回调应持有原始快照，在提交前检查它是否仍然有效。`sheet/setPitchDeck` 的 `expectedDeck`（无已保存文稿时传 `null`）和 `sheet/updatePitchSlide` 的 `expectedDeck` 是同一 store 内的引用快照保护，不是可序列化版本号。`setPitchDeck.sourceSlideIndices` 与新 slides 数组一一对应：数字为提交前的原始页面序号，`null` 表示新页面；它帮助 Loro 保留重排后各页的独立存储身份。映射必须无重复、位置有效、对应原始 ID 一致。`STALE_PITCH_EDIT` 表示目标已变或无法唯一定位，调用方应保留草稿并提示复核，不能把它当作保存成功。

Loro 对重复页面使用内部存储键，公开 `slideId` 不变；普通唯一 ID 页面沿用既有存储键。旧格式整份文稿仍遵循原有覆盖语义，旧客户端的重复 ID 写入问题并未被新版读取兼容性修复。需要编辑重复 ID 文稿的协作者应使用新版；已在旧快照中丢失的内容无法自动恢复。

编辑器的「编辑完整内容 / 查看完整内容」入口按需打开原文面板，覆盖版面省略的条目、内容块和全部六个讲稿字段。只有显式保存才提交；无改动不写入，失败保留完整草稿。讲稿数组中的换行仍属于同一条目，不会拆分、裁剪或去除首尾空白。只读模式显示可选择的完整文字。来源、引用、ID、核验状态及图片地址保持只读；该面板不是来源认证接口。

全屏演示也提供「查看完整内容」，按当前放映页对应的原始位置读取，保留隐藏页和重复 ID 的区别。该入口始终只读，关闭后返回原控件，不改变放映位置或计时器的暂停状态。移动端的「更多操作」提供跳转导图和研究缺口入口，避免底部操作被窄屏裁切。

手动改写已标为 `source` 的事实内容会保留来源记录并降级为 `synthesis`，保留已有核验原因，必要时添加可复用的整页 `manual:source-review` 提示（无位置 claim key）。已有十条提示且无法保留新提示时拒绝保存，不挤掉旧原因。布局移动、讲稿和辅助阅读文本不触发这种事实改写处理。AI 扩写讲稿仍是整页提案：完整讲稿、其他页面修改、最终核验提示和 Q&A 均可在采纳前查看；整页人工核实提示会先进入展示的 After，再由同一结果保存。

宿主原位切换 `readOnly` 时，已打开的草稿保持可见且禁止保存；如果宿主自行卸载编辑器，组件本地草稿也会被卸载。服务端仍须执行真实权限检查，前端保存保护不能代替授权。

图表可通过 `@loomind/core` 的 `projectPitchChart(source)` 获取临时交付结果：`ready` 包含完整数据、实际图表类型与数轴；`incomplete` 表示缺失或不匹配的数据；`unavailable-range` 表示无法可靠交付的数字范围。负数或多系列圆环图会显式改用分组条形图，原始类型和数据保持不变。使用 `getPitchChartNumberFormat`、`formatPitchChartValue` / `formatPitchChartTick` 与对应原生格式代码保持单位和小数显示一致；`%` 是原始数值的字面单位，不进行乘以 100 的转换。`describePitchChartData` 提供完整原始数据说明，供辅助阅读与导出备注使用，不受展示摘录长度限制，也不应写回作者备注。

AI 图表校验要求同一个结构化 `chartCandidate` 支持类别、系列、单位与数值的完整对应关系。允许保持对应关系的重排或子集；名称与单位仅忽略首尾空白，不推断别名、翻译或单位换算。显式 caption 引用必须指向该候选的父主题或覆盖所选点的数值属性主题；候选未提供的引用 ID／页码不能因全局存在而通过。成功匹配会把父主题与所选点加入已有来源依赖，供后续变更检查使用。

这是 AI 校验行为的收紧：数字仅出现于正文、上下文或研究材料，不能证明图表的对应关系。无法验证的图表会变成明确提示，保留旁边的有效内容、caption 与作者备注；这些事实仍可走现有文本、KPI 或表格路径。普通打开、手动保存、导入和导出已保存文稿不会调用该校验；显式生成、续传或 AI 单页操作会调用，包括改写演讲稿。单页提案须由用户接受后才写入原文稿。

直接集成 `@loomind/ai` 时，`synthesizePitchDeck` 会校验完整文稿的 128 KiB 保存上限。显式停止生成并保存部分草稿时，可调用 `prepareGeneratedPitchDeck(draft, locale)`：它计入保存时间戳、在确实超限时精简并保留可见提示，无法满足限制则抛出 `AiClientError`。不要对普通手写修改或向既有文稿接受单页提案调用这个有损容量处理；应校验完整候选文稿并在失败时保留待保存结果。只有保存成功后才能关闭提案或清除临时草稿。

## 验证产物

在仓库根目录运行 `pnpm exec playwright install chromium`（首次）和 `pnpm run test:packages`。检查会在工作区外创建临时项目，用 npm 安装实际 tarball，运行 Node 入口、类型检查和 Vite 生产构建，并在 Chromium 中验证样式和编辑回调。
