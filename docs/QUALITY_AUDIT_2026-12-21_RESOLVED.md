# 主线质量审核 · 已解决问题（2026-12-21 起）

截至 2026-12-26（北京时间），从 `e0061eb` 到 [`bbec664`](https://github.com/Xiejiayun/loomind/commit/bbec664f3c6120433df968cc170a9be40a45d88b)，本轮审核已合入 **60 个 PR**，其中 **56 项修复：40 项产品修复逐项上线并核验，16 项测试与工具修复不触发发布**。另 4 个 PR 是报告更新（#382、#396、#398、#402）。同期独立的 [#400](https://github.com/Xiejiayun/loomind/pull/400) 包含在验证基线中，不计为本轮成果。

合并 #403 后重新同步 `main`，[全量 E2E](https://github.com/Xiejiayun/loomind/actions/runs/51910633906) 首轮 **755 通过、0 失败、23 项按设计跳过**。沙盒转存不再带入失败对话。另行复现的手机半屏面板遮挡导图问题列在[未关闭清单](QUALITY_AUDIT_2026-12-21_OPEN.md)。

## 分级与范围

按独立根因计数，只把修复已合入 `main` 的问题计为已解决。已解决 P1 共 15 项，P2 共 40 项，P3 共 1 项；其中产品修复分别为 15、24、1 项。

| 级别 | 判断依据 |
| --- | --- |
| P0 | 主流程大面积不可用，或有已证实的不可恢复数据损坏。 |
| P1 | 正常操作即可误删、改错对象、意外提交或遗失输入。能撤销不代表可以忽略。 |
| P2 | 功能受限、导航不可达、可测量的性能退化，或测试可能漏报、误报关键行为。 |
| P3 | 不阻塞操作的局部文案、显示或一致性问题。 |

审查覆盖窄屏与桌面操作、键盘与焦点、工作表及大纲、查找替换与撤销、游客和登录草稿、分享协作与通知、AI 历史加载、Pitch 排序、PDF 导出、首屏资源、富文本算法和 E2E 可靠性。代码维护以收敛重复状态和消除已复现的竞态为主，不做无关重排。未复现 P0，不代表没有其他缺陷。

## 测试与工具修复（16 项）

包括 13 项浏览器用例、1 项测试端口校验、1 项预览隔离及 1 项浏览器预装环境调整。按各项合入主线的顺序列出。

| 级别 / PR | 原问题与证据 | 修改及验证 |
| --- | --- | --- |
| P2 [#343](https://github.com/Xiejiayun/loomind/pull/343) · `0f9bcf5` | 离线协作测试接受富文本或纯文本任一输入框，整条路径即使从未运行也可通过。 | 分别预热富文本和阻断编辑器资源，断网编辑，校验纯文本提示、增量被裁剪后的重连、两端收敛和全新上下文重开。本地 Worker/D1、相反引擎的协作者，4/4 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50815245037) |
| P2 [#345](https://github.com/Xiejiayun/loomind/pull/345) · `5907505` | [主线失败轨迹](https://github.com/Xiejiayun/loomind/actions/runs/50816140767/job/156827144078)显示：取消拖动后在 200 ms 回弹中测量 Work，纵坐标由 447.5 变为 391.4，下一次实际拖动 Design。 | 等拖动和行动画结束，定位目标后再从实时源元素起拖。保留取消、落点、顺序、持久化和导航断言。两种引擎各重复五轮，共 20/20 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50819478585) |
| P2 [#351](https://github.com/Xiejiayun/loomind/pull/351) · `a7c888d` | 游客试用测试只检查首屏的部分 API 和非空存储键。漏掉编辑中的云端请求、工作区初始化、邀请，以及登录交接内容丢失。 | 触摸新增并提交唯一标题，跟踪到登录页；仅放行会话查询和登录页挑战请求。校验暂存及本地文档的 schema、完整相等性、标题和返回地址。专项 2/2，整组 32/32 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50829660357) |
| P2 [#363](https://github.com/Xiejiayun/loomind/pull/363) · `f3bf3cc` | 浏览器虚拟时钟安装后仍在走时，暂停到安装瞬间可能抛出 `Cannot fast-forward to the past`，在真正测试输入法、失焦或首页回放之前就失败。 | 将安装时间提前一秒，保留原暂停时刻。双端旧版引入 75 ms 调度间隔即可复现；修复后与目标时间相差 0 ms。相关 22/22、重复 12/12 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50855433941) |
| P2 [#368](https://github.com/Xiejiayun/loomind/pull/368) · `0151eb8` | Excel 导入测试只等到上传成功就刷新，没有证明首次渲染和同步完成，也没确认重开的是同一张图。 | 真实刷新前后都核对网址中的上传 ID、画布标注的 151 个主题及同步状态，保留取消零写入、两张表、150 行、单元格值、备注、筛选及 Worker 回读结果。双端重复 10/10，Excel 和 XMind 合计 14/14。加载中断的产品问题由 [#367](https://github.com/Xiejiayun/loomind/pull/367) 另行修复。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50866037313) |
| P2 [#373](https://github.com/Xiejiayun/loomind/pull/373) · `133d3bb` | 偏移量 `1803` 生成浏览器禁止访问的预览端口 `6000`。12 个用例都没到页面，Chromium 报 `ERR_UNSAFE_PORT`，WebKit 等待导航超时。 | 两套 Playwright 配置在启动前校验预览范围内的 12 个受限端口，报明偏移量、端口和更换建议。不改其他调用或 D1 路径。旧版回归测试先失败，修后脚本 60/60；合法偏移量下移动 2/2、桌面 4/4 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50879920064) |
| P2 [#377](https://github.com/Xiejiayun/loomind/pull/377) · `96fae1e` | 成员接受邀请后立即开始校验图片。一次跨浏览器轨迹显示，超过 1 MiB 的导图请求在断言开始 4,784 ms 后才发出，读取耗时 1,498 ms，图片解码前就已超时。 | 接受邀请和刷新前监听该图的非条件 GET，要求状态 200 并等响应完成，再核对宽度和字节摘要。保留评论隔离、访客和撤销断言，不改时限。临时延迟 5.3 秒后转给真实本地 Worker/D1，旧版失败，修后双端 2/2；共享和存储相关 10/10。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50907761675) |
| P2 [#380](https://github.com/Xiejiayun/loomind/pull/380) · `3c20783` | Playwright 静态预览继承开发环境的 `/api` 代理。临时监听独立开发端口时，未匹配夹具的 GET、POST 都被转发，两种引擎的回归用例都收到监听器返回的 418。 | 静态预览使用独立配置，缺少构建产物立即报错。未匹配请求在本地返回 501 `UNHANDLED_FIXTURE_API`，只记录方法与首段资源。修后移动项目 18/18、桌面图表专项 4/4，监听器收到 0 次请求；另验开发代理、SPA 路由和真实本地 Worker/D1。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50928178131) |
| P2 [#381](https://github.com/Xiejiayun/loomind/pull/381) · `8ac60c7` | 个人库卡片测试点击缩略图后只检查网址。原夹具缺协作检查点，两种引擎虽能显示根和子主题，实际都停在“未同步”。新增同步断言后两端均失败。 | 改由本地 Worker/D1 创建导图，保留缩略图内容、分享不跳转、点击区域及原图 ID 检查，新增画布根、子主题可见和同步完成断言。两端轨迹确认预览读取、实时读取、检查点写入和协作拉取均为 200。重复 8/8、整组 16/16 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50933660724) |
| P2 [#384](https://github.com/Xiejiayun/loomind/pull/384) · `26ef376` | 缓存命中和字体加载失败后重试的 PDF 导出只检查下载事件。把保存结果换成 28 字节的损坏文件，两个引擎的四个旧用例仍全部通过。 | 逐份解析实际下载结果，核对页数、文字、两种字重的中文字体及嵌入数据。测试读取器使用本地标准字体。四个损坏样本全部被拒，真实导出重复 12/12 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50953680643) |
| P2 [#385](https://github.com/Xiejiayun/loomind/pull/385) · `0268f09` | 登录重定向用例在工作区初始化返回 503、或会话确认前提前请求 `/api/workspace/bootstrap` 时仍会通过。旧检查遗漏了单数路径和导图内容。 | 导航前开始跟踪请求，校验会话确认前零工作区读取，跳转后核对最近导图标题、目标链接、缩略图解码及没有错误提示。拒绝原 8 个反例及 4 个快照失败反例。整组 32/32、复跑 24/24；12 份登录轨迹均确认会话、初始化及读图成功。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50958026868) |
| P2 [#392](https://github.com/Xiejiayun/loomind/pull/392) · `9863dbb` | 冷启动重试只检查整图写入，未观察协作增量。临时在首次读图前或首次在线上报中加入模拟增量，旧用例两端 4/4 误通过。这不是产品发生误写的证据。 | 导航前监听目标图的协作请求，区分在线上报与内容写入，等到恢复后活动表的视口上报再检查。增加视口帧反例后，6 个模拟写入全部被拒。整组 10/10；单项重复 8/8，逐份轨迹均有两次状态上报、一次视口、零增量。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50985924925) |
| P2 [#393](https://github.com/Xiejiayun/loomind/pull/393) · `178aa0e` | 来源简报的 5 秒内容断言包含建图及读历史的耗时。组合测试中生成请求在第 5,093 ms 才发出，退出用例还没开始注销就超时。临时延迟历史读取 5.4 秒再交给本地 Worker/D1，旧版双端均复现，随后主题正常出现。 | 创建前监听首次生成请求，要求 HTTP 200 并等模拟流结束，再做原来的内容检查。不改变时限或注销断言。整组 12/12、同样延迟 2/2，14 份轨迹确认响应先于内容检查。两个 503 和两个有响应但缺主题的反例均被拒。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50989491376) |
| P2 [#394](https://github.com/Xiejiayun/loomind/pull/394) · `f2ad652` | 第二个窗口打开已保存的决策图，读图请求在内容断言开始后 4,751 ms 才发出，耗时 313 ms。用例在并发编辑前就超时。延迟读取 5.4 秒，两端均复现，随后主题正常出现。 | 导航前监听该页目标图的实时检查点 GET，确认 200 和响应完成，再按原时限检查标题。覆盖简报冻结、手工编辑和缺失资料恢复。整组 12/12、同样延迟 2/2；8 份轨迹确认顺序。两端分别拒绝 503 和返回其他导图的 200 响应。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50997957718) |
| P2 [#399](https://github.com/Xiejiayun/loomind/pull/399) · `cc7eb22` | 手动 E2E 至少四次在安装浏览器系统依赖时耗尽 15 分钟，尚未执行用例。最近一次命中浏览器缓存，仍有 14 分 53 秒耗在安装阶段。 | 与 SDK 检查共用同版 Playwright 1.63.0 预装镜像，固定镜像摘要和 Ubuntu 24.04 运行器。保留十组测试、原时限及七天失败诊断。脚本测试 61 项、单测 2,138 项、MCP 14 项通过；[分支矩阵](https://github.com/Xiejiayun/loomind/actions/runs/51714182959)和主线均首轮 747 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/51714283484) |
| P2 [#401](https://github.com/Xiejiayun/loomind/pull/401) · `6d3c364` | 旧资料库导航用例连续 5 次通过，但前两次模板读取均返回 503，返回受邀空间时也未等模板加载。 | 仅为两个工作区配置模板 GET，核对受邀空间 → 自有空间 → 受邀空间的模板内容和复制、删除权限。旧夹具及模拟串入另一空间模板的反例均被双端检出。同步 #400 后，2,149 个单测、36 项浏览器回归、专项重复 6/6 通过；[分支矩阵](https://github.com/Xiejiayun/loomind/actions/runs/51719529307)和主线均首轮 747 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/51719489472) |

每项均独立提交并 squash 合并，通过本地 lint、类型检查、单测和构建。前 14 项各有 2,112 个单测；#368 首次短词查询超时及原样复测见[环境问题](QUALITY_AUDIT_2026-12-21_OPEN.md#仍需关注的环境问题)。#373 改动端口校验，#380 隔离测试预览，#399 调整手动 E2E 环境；其余只修改 `apps/web/e2e/`，均不触发生产发布。PR 的 CI 与手动浏览器矩阵是两类不同证据。

## 首批产品修复与发布（38 项）

2026-12-23，用户针对逐项合并、自动上线并核验这 38 项的方案确认“请你按照顺序依次合并”。当时 `production` 未设必需审核人；本次授权范围仅为下表 38 项，每个提交链接指向对应的完整发布 SHA。按 P1 → P2 → P3、同级按编号升序执行，首项于 12 月 23 日 14:45 合并，最后一项于 12 月 24 日 01:00 合并。#348 是第一个 P2，同步时原分支落后 28 个主线提交，复验后于 12 月 23 日 18:47 合并。

- **合并前**：以最新 `origin/main` 为基线，逐项核对改动，变基后重跑冻结安装、lint、类型检查、单测、构建、相关浏览器用例和适用的 SDK 检查。核对 PR 头提交及 CI 后 squash 合并。下表第三列是定位问题时的专项数据，最后一列是合并前最终通过的**单测数 / 浏览器用例数**和两次工作流链接。不同 PR 的覆盖有重叠，不能相加。首轮异常另见[未关闭清单](QUALITY_AUDIT_2026-12-21_OPEN.md)。
- **合并后**：逐项核对合并提交的文件树与受测分支相同，父提交为上一项的合并结果。按[发布顺序](DEPLOYMENT.md#发布顺序)检查可复用 CI、目标 SHA、D1 恢复点及迁移、域名与 API 健康、实际 Worker 版本及流量。38 次发布均确认目标版本独占 100% 流量，下一项发布前的旧版本也与上一项一致。此处记录的是各次核验时的流量，不是多个版本同时在线。
- **线上复核**：每次另用全新 Chromium 游客上下文检查首页、本机沙盒编辑和工作表按键，通过后才合并下一项。#348 另验切表、Tab 新增和内容隔离；#383 验证纯文字图零插画请求、选择插画主题后加载并显示；#395 仅在浏览器端阻断入口，检查提示和原地址刷新；#349 验证英德切换及保留已有标题。未向生产写入测试导图。
- **最终版本**：`d908bbda561b619fbab72e3729ed1626d044cbb7`，Worker `fd10349a-8394-449a-903a-f44233360e76`，12 月 24 日 01:06 完成[生产核验](https://github.com/Xiejiayun/loomind/actions/runs/51388750099)及游客复核。相对 `c91610f` 变更 100 个文件；与[合并前组合预演](https://github.com/Xiejiayun/loomind/blob/c91610f12cbb6863a87ffa1f0aa89b6e61bf0aba/docs/QUALITY_AUDIT_2026-12-21_OPEN.md#最终组合复核)的受测树 `3bbd841` 相比，除两份审核报告外没有差异。

**实际处理了 6 个 PR 的变基冲突。** #379 保留未提交输入保护和富文本就绪后的焦点移交；#352、#353 同时保留按主题 ID 定位、拒绝后不前进、跨表展开与独立撤销；#367 保留刷新提交及取消预加载两组用例；#388 保留输入法判断和共享收件箱；#390 在该共享状态上保留过期响应保护，写入成功才更新未读总数，失败时提示。

### P1 · 避免误删、改错对象和丢失输入

| PR / 主线提交 | 触发方式与影响 | 修复边界与专项验证 | 合并前复验 / 发布 |
| --- | --- | --- | --- |
| [#344](https://github.com/Xiejiayun/loomind/pull/344) 工作表键盘 · [`6389a8f`](https://github.com/Xiejiayun/loomind/commit/6389a8f835765a31b10984ba9578dda90bb3fbac) | 选中非根分支，将焦点移到表签。Delete、剪切会移除原分支，Tab 会添加孩子；方向键或重命名会丢失表签焦点。 | 表签及内部删除按钮自行处理输入，画布尊重已处理的键。旧版双端 4 个失败，修复后含画布正常删除、焦点恢复等 14 项通过。 | 2112 / 42 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51020158565) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51268956722) |
| [#346](https://github.com/Xiejiayun/loomind/pull/346) 游客刷新 · [`48b5fa4`](https://github.com/Xiejiayun/loomind/commit/48b5fa4593efc8fbff23405a00ab8b9dde33035e) | 在 `/sandbox` 编辑后不失焦便刷新。保存时模型仍是旧值，标题、大纲行及备注、表名或批注可能丢失。 | 只在 `pagehide` 让本宿主活动编辑框走原有失焦提交，再保存草稿。富文本、纯文本降级、取消、连贯刷新等 16/16 通过。不在切换浏览器标签时强制提交。 | 2112 / 40 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51270992833) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51271857901) |
| [#347](https://github.com/Xiejiayun/loomind/pull/347) 已提交、未落盘 · [`ef89c69`](https://github.com/Xiejiayun/loomind/commit/ef89c694a828bb073b28d1bcfdab0fd30ff1cccb) | 登录后离线修改并提交，立即刷新。250 ms 防抖及异步 IndexedDB 写入来不及完成，较早的写入还可能掩盖新编辑。 | 按编辑代次跟踪持久化，隐藏时请求写入；本地或云端确认前提示离开。旧版单测和浏览器均失败。工作区单测 47/47，浏览器 18/18，[分支全量](https://github.com/Xiejiayun/loomind/actions/runs/50824293030) 503 通过、23 跳过（重跑安装超时作业）。 | 2114 / 32 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51273921451) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51274713749) |
| [#357](https://github.com/Xiejiayun/loomind/pull/357) 大纲行内控件 · [`4d9613e`](https://github.com/Xiejiayun/loomind/commit/4d9613e828e97b1fa8dba614fe7f73aa81f82efc) | 备注按钮上 Delete 移除整支，Enter 新建同级。侧栏剪切可能删除画布另一个选中主题，Tab 既缩进又建子节点。 | 仅大纲行本身处理行命令，子控件接收原生输入，键盘聚焦时显示操作。侧栏和全屏两端旧版 10/12 失败，修后 12/12 通过。 | 2114 / 38 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51276576754) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51277716004) |
| [#358](https://github.com/Xiejiayun/loomind/pull/358) 替换错位 · [`4f852b6`](https://github.com/Xiejiayun/loomind/commit/4f852b6ea3daf54f3747aa55c6665d2159143ceb) | 从第 3/3 个命中替换后高亮回到第一个，计数仍为 2/2。替换文本仍含查询词时，下一次可能把 `Drafted` 再改成 `Drafteded`。 | 由同一主题 ID 派生高亮、计数和写入目标；失败不前进，换词重置。首尾回绕、匹配文本、大小写筛选等双端旧版 6 例失败，修后 6/6 通过。 | 2114 / 38 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51279087476) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51280230383) |
| [#359](https://github.com/Xiejiayun/loomind/pull/359) 尚未提交 · [`44d9e64`](https://github.com/Xiejiayun/loomind/commit/44d9e64a7aa4ba81246a707e1dac919b1724d6bc) | 登录后仍在编辑的文本或格式未进入模型，即使存储完全同步，刷新也会静默丢失。与 #347 是相邻但不同的窗口。 | 登录编辑器启用可选离页提示，SDK 默认关闭，只读不启用。恢复原值、取消或提交会撤掉该提示；取消刷新可继续输入。旧版 8 例失败，修后 10/10；富文本转换 6/6，含导入空文本节点。 | 2115 / 58 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51282087092) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51283189898) |
| [#361](https://github.com/Xiejiayun/loomind/pull/361) 结束编辑后抢焦点 · [`2d66dcc`](https://github.com/Xiejiayun/loomind/commit/2d66dcc11a76e64fba3ce878a0910ae38b2a9341) | Enter 或 Escape 后立即 F2 再编辑，上一帧的焦点回调使新输入意外提交；工具栏也会丢焦点。 | 结束编辑时同步归还现有主题的焦点；主动失焦不抢回。旧版 4 例失败，含输入法及纯文本降级的 14 项通过。调整时钟设置后，新增场景重复 16/16 通过。 | 2115 / 44 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51284736672) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51285854860) |
| [#362](https://github.com/Xiejiayun/loomind/pull/362) 画布内控件 · [`1a6972b`](https://github.com/Xiejiayun/loomind/commit/1a6972bcfcdc5231fe1176febb5f142d30b596a6) | 焦点移至任务按钮或链接后，Delete、退格或剪切仍会删掉原选中分支；空格可能误折叠，Tab 可能建子节点。 | 控件保留原生操作；画布只处理自己的按键与剪贴板命令，保留撤销、重做和缩放。旧版 8 例失败，修后 8/8，含普通主题删除的相关用例 44/44 通过。 | 2115 / 50 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51287420041) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51288744816) |
| [#364](https://github.com/Xiejiayun/loomind/pull/364) 方向键后抢焦点 · [`49b6a6d`](https://github.com/Xiejiayun/loomind/commit/49b6a6dfa3e0dfe9851c7cf0c938aa6887c5e82d) | 方向键切换后立即 F2 输入或聚焦导出，延迟回调会把焦点抢回主题，意外提交新输入。 | 布局完成后仅在仍选中目标且未开始编辑时聚焦，支持屏外目标重新挂载。旧版 4 例失败，修后相关浏览器 16/16，单测 19/19。 | 2115 / 40 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51290262361) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51291495629) |
| [#370](https://github.com/Xiejiayun/loomind/pull/370) 后退再前进 · [`1acd42e`](https://github.com/Xiejiayun/loomind/commit/1acd42e7dc55cdedc729294e3ecd273fb9fb3973) | 在游客画布或工作区保持输入焦点，后退到站内首页，再前进。编辑器已卸载，但没有触发整页离开事件，重开看到旧值。 | 仅路径变化时先让活动编辑框提交。双端旧版 8 例失败；修后含富文本、取消、页内锚点、表名与本地 Worker/D1 备注回读的相关回归 102/102，保留连续重定向检查。 | 2115 / 50 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51293208480) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51295184262) |
| [#371](https://github.com/Xiejiayun/loomind/pull/371) 工作区输入法误提交 · [`edd3f6a`](https://github.com/Xiejiayun/loomind/commit/edd3f6a3aaf4f50353d208651769d06ffc936d9e) | 搜索框确认候选，或在首页按 Ctrl+Enter，若只有键码 229，页面跳转到新导图并发出一次 AI 请求。取消候选还会关闭搜索，或使移动侧栏消失。 | 独立于编辑器的工作区按键处理同时识别两种合成信号。双端旧版 8 例失败，修后相关回归 88/88，重复 16/16。轨迹核对选词零请求、主动确认后一次模拟流请求及用户原文。合成事件不代替真机输入法，未调用真实模型。 | 2115 / 42 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51297162471) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51297926169) |
| [#374](https://github.com/Xiejiayun/loomind/pull/374) 激活搜索结果误改导图 · [`0898d3e`](https://github.com/Xiejiayun/loomind/commit/0898d3e853ab7c3e3ca9e6771029bb92a27ee434) | Ctrl+K、下箭头选中非根主题，按一次 Enter。命令面板关闭后，画布再次处理同一按键，2 个主题变成 3 个。点击结果后立即 F2 输入，延迟聚焦还会使输入提前提交，或抢走工具栏焦点。 | 画布跳过已处理的按键；仅在没有新焦点时聚焦仍被选中的主题。旧版双端 6 例失败，修后 6/6、相关回归 42/42。验证再次 Enter 仍能新增同级、F2 后 Escape 能取消，以及工具栏保留焦点。 | 2115 / 52 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51299760596) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51300807321) |
| [#378](https://github.com/Xiejiayun/loomind/pull/378) 首个富文本框被替换 · [`8e64b5c`](https://github.com/Xiejiayun/loomind/commit/8e64b5ca8b9eca08005e500f5facd27351efff17) | 冷启动后 F2，编辑框已聚焦并显示追加的 ` Q3`。若计时器先于下一次消息任务执行，Chromium 会提前提交，WebKit 会换掉编辑框并丢字。不需要像 #361 那样先结束一次编辑。 | 让 TipTap 在组件挂载后创建实例，不聚焦渲染期的临时实例。控制首次聚焦后的任务顺序，旧版两端均失败，修后 2/2、重复 10/10、关联回归 22/22，含离线编辑和本地 Worker/D1 重开。 | 2115 / 46 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51303525466) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51304920460) |
| [#379](https://github.com/Xiejiayun/loomind/pull/379) 编辑器脚本下载中丢字 · [`5dcedac`](https://github.com/Xiejiayun/loomind/commit/5dcedaccb2687666c722800ec0e1513b0bf1f8b0) | 在 `/sandbox` 暂停首次 `TopicEditor` 请求，选中根主题输入 `Launch` 并按 Enter，放行后只剩 `L`；F2 后输入会全部丢失，Escape 也不能取消。与 #378 不同，此时富文本框尚未创建。 | 立即启用纯文本框；输入、移光标、指针操作或开始选词后，本次保留原框。未操作时等富文本实例就绪再移交焦点。旧版双端 12 例失败；修后移交探测 16/16、重复回归 42/42、关联回归 20/20，含无按键插入、合成输入和离线重连。 | 2115 / 76 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51307727517) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51309968948) |

### P2 · 可达性、功能与性能

| PR / 主线提交 | 触发方式与影响 | 修复边界与专项验证 | 合并前复验 / 发布 |
| --- | --- | --- | --- |
| [#348](https://github.com/Xiejiayun/loomind/pull/348) 换表选择 · [`5b1a79c`](https://github.com/Xiejiayun/loomind/commit/5b1a79c357abd5d896003eaa9114edb24ff7426e) | 新增或切换工作表后，旧的选择、编辑或钻取状态可能残留，画布无可聚焦的主题。 | 监听活动工作表身份变化，清理旧状态并选中新根。Local/Loro 核心专项 29 项、双端浏览器 2 项通过。 | 2119 / 44 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51311957875) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51313119555) |
| [#350](https://github.com/Xiejiayun/loomind/pull/350) 表签溢出 · [`af3f33a`](https://github.com/Xiejiayun/loomind/commit/af3f33a42ca2cf395b765c4b6cfe69f093697e73) | 新增工作表时，320 px 视口中选中标签可见比例为 0%，390 px 下仅 20.3%。 | 选择或尺寸变化时只滚动表签容器，不改宿主滚动和焦点。双端新增、重载、切回通过，另验旋转、手动滑动和缩放。 | 2119 / 34 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51314696986) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51316058862) |
| [#352](https://github.com/Xiejiayun/loomind/pull/352) 导航到隐藏主题 · [`3f0b0fe`](https://github.com/Xiejiayun/loomind/commit/3f0b0fe8783203eb6fc4440088ec85e1604b4116) | 钻取后命令面板跳转、只读查找、跨表深链接或侧栏筛选，会选中画布上看不到的主题。 | 仅按需展开，布局提交后居中，保留查找框或大纲焦点。初版复现 6 例；补测大纲又复现 4 例。新提交重复 20/20、关联浏览器 18/18、单测 26/26，含只读零写入。[旧提交全量](https://github.com/Xiejiayun/loomind/actions/runs/50834869554) 507 通过、23 跳过，未含大纲修复。 | 2119 / 58 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51318131167) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51319523211) |
| [#353](https://github.com/Xiejiayun/loomind/pull/353) 批量替换与撤销 · [`83ce1f1`](https://github.com/Xiejiayun/loomind/commit/83ce1f167fbe1c8bddc142bcd0e3875a00f869c8) | 同时间戳下两次替换合并到一个撤销步骤；逐字段派发会反复通知全部订阅者。 | 单批不复用时间键，多批使用独立操作 ID。按主题引用估算限制批量，不拆同一主题；遇拒停止，不承诺跨批原子性。双端固定时钟 4/4、两种适配器专项 9 项通过。 | 2124 / 42 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51321473616) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51322826549) |
| [#354](https://github.com/Xiejiayun/loomind/pull/354) 富文本替换 · [`23ba6b4`](https://github.com/Xiejiayun/loomind/commit/23ba6b461986f390829a0d45f13e18bb5aab4872) | 每次命中及间隔切片都重复扫描格式片段，碎片化标题越长开销越大。 | 单向遍历格式和匹配，保留跨段起始格式及深拷贝。6,000 组确定性输入的完整结果和计数等价，另测 Unicode、相邻命中、删除和空段。 | 2125 / 36 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51324386398) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51325707984) |
| [#355](https://github.com/Xiejiayun/loomind/pull/355) 全屏大纲搜索 · [`a474a5e`](https://github.com/Xiejiayun/loomind/commit/a474a5e7ca1d700c87556a5f04d835fe57dbac26) | 全屏时打开的是被遮住的画布查找栏；正在编辑的内容也可能没有进入结果。 | 查找聚焦可见筛选框，编辑者替换先提交再返回画布；只读不写。旧版 6 例失败，修后 6/6，另验只读 Meta+F 和命令面板。 | 2125 / 54 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51327284507) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51328342805) |
| [#356](https://github.com/Xiejiayun/loomind/pull/356) AI 历史未就绪 · [`bce5a87`](https://github.com/Xiejiayun/loomind/commit/bce5a8702a83905d5e2daf213f68f22ff24782c4) | [失败运行](https://github.com/Xiejiayun/loomind/actions/runs/50832789602)中历史查询耗时 432 ms，用户已确认重生成；界面把加载中误判为缺资料，未发起生成。 | 分开加载中与确实缺快照两种状态。保留输入，历史就绪后才允许生成。真实本地 Worker/D1 配合模拟 SSE，专项 4/4、相关 20/20；[分支全量](https://github.com/Xiejiayun/loomind/actions/runs/50838916728) 503 通过、23 跳过。 | 2125 / 36 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51330083594) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51331478209) |
| [#360](https://github.com/Xiejiayun/loomind/pull/360) 分享列表竞态 · [`1627a81`](https://github.com/Xiejiayun/loomind/commit/1627a81ec1b7fcb24e15b2de38fc6fed343e6766) | 创建邀请成功后，较早发出的空列表迟到，撤销入口消失；所有者仍能保存整图，但实时增量停止发送。 | 按 ID 调和首次列表与已确认的创建、更新和撤销，同步共享状态。真实本地 Worker/D1 双端旧版 4 例失败，四种顺序重复 16/16 通过。相关只读用例首次 2 例超时，原样串行复跑通过。 | 2125 / 32 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51333248053) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51334124296) |
| [#365](https://github.com/Xiejiayun/loomind/pull/365) 新增后误进入编辑 · [`523432d`](https://github.com/Xiejiayun/loomind/commit/523432ddf4eb2bb8107ffff605d63ef19b48737a) | 键盘、底栏或菜单新增后立刻聚焦导出，下一帧会丢焦点。给浮动根插入同级或父级未生效时，还会选中不存在的主题并锁住快捷键。 | 八处入口共用同步插入逻辑，检查命令结果、活动表及新主题是否存在。双端旧版 14 例失败，修后 14/14；相关浏览器 112/112、两个适配器专项 17/17。 | 2131 / 70 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51335796461) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51336966266) |
| [#366](https://github.com/Xiejiayun/loomind/pull/366) 窄屏输入框被遮挡 · [`ac534a2`](https://github.com/Xiejiayun/loomind/commit/ac534a230bc54cb39c6d9f90f5a63d1b9c8198a8) | 在右侧插入子节点，标题在 Chromium 320 px 完全不可见，在 WebKit 390 px 仅露出 33.8%。靠近底栏创建浮动主题时，标题被盖住约 24.9 px。 | 编辑开始或视口变化时按需平移，保留缩放和已可见主题的位置。旧版 4 例失败、2 个对照通过；修后 6/6，相关浏览器 68/68，专项单测 34/34。 | 2131 / 68 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51338706668) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51340118565) |
| [#367](https://github.com/Xiejiayun/loomind/pull/367) 离页被抢回 · [`2a59dd8`](https://github.com/Xiejiayun/loomind/commit/2a59dd86c4a55563727399946914ec2e120bb4c7) | WebKit 在编辑器预加载未完成时刷新或离开，取消请求后触发 `vite:preloadError`，错误恢复会再次刷新并消耗 15 秒冷却。实测有 `/sandbox → / → /sandbox` 三次文档请求。 | 在 `beforeunload` 后一秒内不抢先重载，`pageshow` 时清除离页标记。窗口有界，避免取消离页后永久失去恢复能力，不保证任意时延。旧版 2 项单测和 2 项 WebKit 失败；修后单测 9/9，双端重复 16/16，相关 22/22，覆盖真实故障、离线和 Excel。 | 2133 / 62 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51342155109) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51342962657) |
| [#369](https://github.com/Xiejiayun/loomind/pull/369) 输入法取消候选 · [`c10bf73`](https://github.com/Xiejiayun/loomind/commit/c10bf73a9667c65e82f1bad6dfab0c9568fffc07) | 确认候选前按 Escape，查找、替换或命令面板一起关闭，命令搜索草稿丢失。 | 编辑器窗口与输入框复用合成事件判断，识别 `isComposing` 或单独的键码 229，非输入法状态下仍可正常退出。双引擎合成事件旧版 8 例失败，修后相关用例 36/36、专项单测 9/9。尚需真实输入法验收。 | 2133 / 60 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51344690257) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51346033268) |
| [#372](https://github.com/Xiejiayun/loomind/pull/372) 关闭命令面板丢焦点 · [`b181352`](https://github.com/Xiejiayun/loomind/commit/b1813529a5b74216a58c4486b7d3196282b0c73d) | 从首页草稿或画布打开搜索，再按 Escape，焦点落到页面本身。编辑器把再次按 Ctrl+K 当成列表上移，移动侧栏入口也无法回焦。 | 先记录原焦点再聚焦搜索，主动转交焦点时不抢回。双端旧版 10 例失败、2 项对照通过；修后专项 14/14、相关 68/68，覆盖光标位置、F2、重复打开、Ctrl+J/P、主题跳转和查找。 | 2133 / 62 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51347749659) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51349174170) |
| [#375](https://github.com/Xiejiayun/loomind/pull/375) 主题内部链接 · [`f7f668c`](https://github.com/Xiejiayun/loomind/commit/f7f668cc454b9ecbf2267b6013568d5896efe265) | 钻取后点击链接，目标在本支折叠深处或另一个分支时，大纲已选中但画布无目标。只读跨表跳转的目标可见比例为 0%。 | 切表和展开后用新布局按需平移，只在目标位于钻取范围外时退出。已可见目标不移动，不改外部网址和跨图链接。旧版双端 6 例失败；含原位对照重复 16/16，关联浏览器 44/44、单测 26/26，验证只读不写入。 | 2133 / 54 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51350866776) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51352260208) |
| [#376](https://github.com/Xiejiayun/loomind/pull/376) 新图多读一次聊天记录 · [`bcca198`](https://github.com/Xiejiayun/loomind/commit/bcca19865c20734130cce1c6abf445f62c1aa7a7) | 首页用 AI 新建图，连续输入两轮。消费首条提示后，已打开的面板又发起历史查询，重复进入加载状态。关闭面板前，Chromium 请求顺序为 GET/POST/POST，WebKit 为 POST/GET/POST。 | 只在切换持久化对象或重开面板时初始化历史，首轮仍读本地。模拟聊天及 SSE，修后先 POST/POST，重开才 GET。双端重复 8/8、相关浏览器 46/46、专项单测 43/43。#356 保护的是必要查询尚未完成时的输入。 | 2133 / 56 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51354264959) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51355677989) |
| [#383](https://github.com/Xiejiayun/loomind/pull/383) 插画库 · [`a800a18`](https://github.com/Xiejiayun/loomind/commit/a800a1802c0e025c2e792824b73b6abdd760c2f0) | 打开不含插画的游客画布，若两份插画资源挂起，画布也无法编辑。 | Web 端按需加载并校验资源，允许失败重试；需要插画的演示与视觉导出等加载完成，SDK 同步接口不变。原始构建文件少加载 1,513,369 字节，测量口径及离线复验见后文。 | 2133 / 68 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51360177104) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51361683372) |
| [#386](https://github.com/Xiejiayun/loomind/pull/386) Pitch 快速排序 · [`13f794d`](https://github.com/Xiejiayun/loomind/commit/13f794d8e2ecc41acbd8af532149230cca6ef67a) | [主线轨迹](https://github.com/Xiejiayun/loomind/actions/runs/50954452403/job/157301984930)中空格抓起幻灯片后紧接的方向键被漏掉。此时 Escape 会退出整个演示；列表滚动时立即放下还可能用旧位置。 | 抓起时同步监听当前手柄，按实际目标统一排序、焦点和播报，取消时清理监听。暂停定时器后旧版 4/4 失败，修后重复 36/36、整组 26/26，通过长列表反向移动、Tab 放下、取消后鼠标拖动等检查。 | 2133 / 54 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51364620505) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51366064241) |
| [#387](https://github.com/Xiejiayun/loomind/pull/387) 菜单遮挡 · [`2a7f859`](https://github.com/Xiejiayun/loomind/commit/2a7f859ee2bc24976a795871a894c533a3a24694) | 手机侧栏按钮与错误提示、邀请分别重叠 34、42 px；768 px 收起侧栏后仍重叠 20、28 px。长错误文本在 320 px 视口造成 729 px 横向溢出。 | 按按钮尺寸和边距留空，长文本及操作可换行。旧版 12 例失败，修后重复 36/36、相关 54/54，最终工作区整组 20/20。另测十种语言、两引擎、八种布局，160 次无溢出、20/20 触摸跳转成功。 | 2133 / 42 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51368646017) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51369518081) |
| [#388](https://github.com/Xiejiayun/loomind/pull/388) 邀请状态不一致 · [`a0bfddf`](https://github.com/Xiejiayun/loomind/commit/a0bfddfb52e3e090035af859c9116b193e9141c8) | 从共享页接受邀请后，编辑器显示 0，侧栏仍显示 1。初始化或窗口重新聚焦的迟到响应还会恢复已拒绝的邀请及按钮。 | 工作区和编辑器共享通知源，写入成功才按邀请 ID 排除迟到结果，保留同期新邀请及未读消息。分页总数不确定时重查。旧版 6 例失败，另复现 42 应为 41。修复后本地 Worker/D1 及受控乱序重复 16/16、相关 108/108，覆盖失败重试和同一资源新邀请。 | 2133 / 68 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51371792505) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51372887078) |
| [#389](https://github.com/Xiejiayun/loomind/pull/389) 全部已读失败 · [`d0094de`](https://github.com/Xiejiayun/loomind/commit/d0094de775c9ebf5e1b1baeb7c4696fa2b3c8019) | 空收件箱及含两张共享图的收件箱均返回 503。D1 将 `INSERT … SELECT … FROM … ON CONFLICT` 中的 `ON` 当作可能的连接条件，无法解析后续的 `DO`。 | 在 `SELECT` 加 `WHERE true` 消除语法歧义，不改可读范围。D1 回归从 503 变为 200，整组 12/12。双端本地 Worker 实测 4/4：空账号更新 0 张，有评论和提及的账号更新 2 张，角标 3 → 1，刷新后邀请仍可处理。相关 10/10、单测 2,113 项通过。 | 2134 / 48 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51374697379) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51375914838) |
| [#390](https://github.com/Xiejiayun/loomind/pull/390) 角标和全部已读按钮 · [`be95833`](https://github.com/Xiejiayun/loomind/commit/be95833f279b0241d411438215ee5bc52fac1203) | 有 47 条未读时，打开一张有 3 条未读评论的图，请求还没返回，角标就变成 39 而非 44。写入失败也会消除未读；前 40 条都是邀请时，无法将其余评论标为已读。 | 写入确认后重查总数，失败保留未读并提示；按全部未读评论及提及判断按钮是否可用，迟到的列表不能覆盖新结果。旧版 6 例失败；双端重复 18/18、快速 503 对照 6/6、相关 26/26，单测 2,112 项通过。 | 2134 / 62 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51378737320) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51379743075) |
| [#391](https://github.com/Xiejiayun/loomind/pull/391) 未读排在页外 · [`0369d99`](https://github.com/Xiejiayun/loomind/commit/0369d99821beba6380fb172a535592c9f6ad5352) | 一张图有 1 条旧未读，另一张有 40 条新已读。两端角标都是 1，列表却全是已读。各来源先截断再排序，提及、评论、回复都受影响。请求 51 条时，第 51 条邀请也会被已读评论挤掉。 | 各来源先按未读、时间排序再截断，待处理邀请按校验后的页大小取数。保留 40 条默认值、100 条上限和独立邀请接口。4 个 D1 反例修复后整组 15/15；双端首行可见、打开对应讨论并清零，重复 4/4、相关 10/10。单测原样复跑 2,116/2,116。 | 2138 / 50 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51381635488) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51382835742) |
| [#395](https://github.com/Xiejiayun/loomind/pull/395) 启动白屏 · [`7a44f8b`](https://github.com/Xiejiayun/loomind/commit/7a44f8b2fa984e05b383ae73dfb0c10aa5c050d8) | HTML 已返回，但入口脚本或首批依赖加载失败时，React 和错误处理均未启动，页面没有任何提示。主线上模拟图标脚本 503，双端均复现。 | 在原挂载点放置不依赖脚本的恢复提示，样式可用时延后 2 秒显示。正常启动自动移除，不主动刷新。Worker、首页、登录及工作区 48/48，新增用例另重复 12/12。见[恢复边界](#首次加载失败)。 | 2138 / 62 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51384705987) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51385662873) |

### P3 · 文案一致性

| PR / 主线提交 | 触发方式与影响 | 修复边界与专项验证 | 合并前复验 / 发布 |
| --- | --- | --- | --- |
| [#349](https://github.com/Xiejiayun/loomind/pull/349) 工作表语言 · [`d908bbd`](https://github.com/Xiejiayun/loomind/commit/d908bbda561b619fbab72e3729ed1626d044cbb7) | 英文界面新建工作表，根主题为英文，三个子主题仍是中文。 | 新建时按编辑器当前语言生成子主题，不改已有标题和无头工厂契约。双端英德切换、重载和切回通过；十种界面语言另测 20/20。 | 2138 / 34 · [CI](https://github.com/Xiejiayun/loomind/actions/runs/51387357784) · [生产](https://github.com/Xiejiayun/loomind/actions/runs/51388750099) |

### 插画库测量与复验

在 `133d3bb` 的本地构建中，分别用全新 Chromium 320 px 和 WebKit 390 px 上下文打开 `/`、`/app` 和 `/sandbox`，等网络空闲后按 URL 去重 `/assets/` 请求，对应 5 / 20 / 28 个文件，原始构建产物分别为 596,479 / 1,027,253 / 3,719,751 字节。六次均未发现横向溢出、重复 ID 或失效的 ARIA 标签引用。这里不是网络传输量，也不是生产加载时间。

默认游客画布有 11 个主题、0 张主题插画，但首屏仍依赖 `artwork-catalog`（754,014 字节）和 `artwork-vectors`（767,289 字节）。只挂起这两个请求约 2 秒，两种引擎各两次都未显示画布；放行后可用 F2 编辑。两份文件共 1,521,303 字节，不能推断正常网络下一定延迟 2 秒。

`#383` 将 Web 加载与 SDK 的同步实现分开。相同口径下 `/sandbox` 降至 26 个文件、2,206,382 字节，减少 40.68%；两端均未请求插画库。`/` 与 `/app` 请求数仍为 5 和 20。测过插画主题、只读切表、缩略图及 SVG 导出，另验实际安装的 SDK。首版[分支全量](https://github.com/Xiejiayun/loomind/actions/runs/50949996814)有一次 WebKit 离线预览失败，改为本地 blob 失败后仅尝试一次 SVG 数据网址，检查图片确实解码，未放宽离线断言。

[最终分支全量](https://github.com/Xiejiayun/loomind/actions/runs/50953680690)移动 504 通过，桌面 13 通过，合计 23 跳过。首轮离线预览通过；3/8 分片安装浏览器依赖超时，8/8 分片 WebKit 刷新空白图被中断。轨迹显示两次文档读取，无插画请求，不能据此确认与 #367 同因。原样本地重复 3/3，远端两作业重跑 65/65 和 64/64，未把重跑重复计数。

### 首次加载失败

#395 解决的是失败后没有提示，不是浏览器传输失败本身。与 #367 的运行中按需加载不同，这时应用还没有安装恢复监听器。16 份本地 Worker 轨迹均确认：脚本返回 503 后页面未自行跳转；入口失败后手动刷新，或预加载依赖失败后在同一浏览器上下文用原地址新开标签页，脚本返回 200，画布可用，查询参数和片段保留。另测慢加载、禁用脚本、脚本和样式同时失败等情形，两端共 8/8 通过。诊断时 WebKit 在入口被挂起时等待截图超时，录屏中提示已可见；改为放行入口后再截恢复图，正式用例未改时限。

在不拦截浏览器请求的本地 HTTP 服务中，分别模拟图标或 React 依赖返回 503。服务恢复后，Chromium 刷新可用，WebKit 有时不重新请求已失败的预加载依赖，需要在新标签页重开。两种缓存头、三种预加载策略、三种响应情形、两种引擎共 36 组对照。人为延迟入口 120 ms 时，移除预加载把依赖首次请求从 11–24 ms 推迟到 142–157 ms。因此保留预加载，并明确提示两种手动恢复方式。这不是线上延迟测量，不保证网络仍不可用时能恢复。

`bb49f77` 的[分支全量 E2E](https://github.com/Xiejiayun/loomind/actions/runs/51008114841)首轮 507 通过、0 失败、23 跳过（移动 494 / 0 / 14，桌面 13 / 0 / 9）。预览只记录了四次预期的隔离探测。该运行包含 #395 的四项新增检查，不包含其余 37 个产品 PR。

### 性能测量口径

- **#353**：本地 Node 26，500 个同级主题 × 四字段，预热后交替九次取中位数。订阅通知 2,000 → 1；Local 23.66 → 5.88 ms，Loro 43.76 → 30.85 ms。每次均校验 2,000 个结果和一次撤销。
- **#354**：相同进程交替粗体和斜体 `Ax`，替换 `A` 为 `B`，预热后交替七次取中位数。1,000 / 2,000 / 4,000 / 8,000 段分别从 10.20 / 34.54 / 126.28 / 219.02 ms 降至 1.85 / 3.79 / 7.73 / 16.18 ms。
- **#391**：本地 D1 建 20 张图，含 3,000 条评论、3,000 条回复、1,000 条提及，另有 101 条邀请。取 1 / 40 / 51 / 100 条时，各来源的候选与仅未读查询相同。修复前后未读统计一致，五个查询各自报告的读取行数也相同；这不代表排序耗时不变。
- 这些都是特定输入的局部测量，不能相加或外推为浏览器整图、设备或生产延迟收益。

## 单独批准的 P1 · 迟到的 AI 聊天面板抢走主题输入

- **影响与定位。** 从大纲建图后立即输入 `Unsynced branch`，主题可能只保存 `U`，其余文字进入聊天框。#383、#387 本地首轮分别为 67/68、41/42，串行复跑虽通过，控制聊天脚本的加载顺序后，在 #383 的基线和分支上仍各复现 4/4。不是据此判定插画或通知样式引入了回归。
- **修复与反例。** [#397](https://github.com/Xiejiayun/loomind/pull/397) 将挂载时的无条件聚焦改为仅在页面空闲或焦点仍在本次打开面板的控件上时聚焦，关闭时取消待执行回调。在 `d908bbd` 用本地 Worker/D1 延后加载面板，Chromium 和 WebKit 的纯文本、富文本及仅选中主题三种情形共 6/6 复现，空闲对照 2/2 通过。修复后含主动重开在内重复三轮 24/24 通过，标题完整、聊天草稿为空。
- **合并前。** `e633061` 的[分支矩阵](https://github.com/Xiejiayun/loomind/actions/runs/51394191029)首轮 747 通过、23 跳过。同步 #398 后，最终提交 `ac4f875` 通过冻结安装、lint、类型检查、2,138 个单测、构建、14 项 MCP、96 项相关浏览器回归、SDK 打包安装和 [PR CI](https://github.com/Xiejiayun/loomind/actions/runs/51399897018)。两批检查有重叠，不合计。
- **批准与发布。** 2026-12-25 用户单独确认合并并上线 #397，`production` 当时无必需审核人。本次授权只覆盖该修复。北京时间 10:43 squash 合入 [`e6a2e5b67b68aa8a8fa6a413141275e0b6aaa1e5`](https://github.com/Xiejiayun/loomind/commit/e6a2e5b67b68aa8a8fa6a413141275e0b6aaa1e5)，文件树与受测提交相同。[生产工作流](https://github.com/Xiejiayun/loomind/actions/runs/51711423289)首轮通过复用 CI、构建与主线复核、D1 恢复点与迁移、域名及 API 检查。10:48 确认 Worker `0005f86e-3f52-4034-90c9-8bd1d5000feb` 占当时 100% 流量，前版为首批末次发布版本。
- **上线复核。** 新游客上下文验证首页、会话、面板迟到时主题焦点和完整标题、重开面板、刷新及工作表按键。Chromium / WebKit 分别用时 2,087 / 4,931 ms，各只有两次会话 GET。游客没有聊天输入框，真实输入框由本地 Worker/D1 场景覆盖；未在生产调用模型或写入导图。

## 单独批准的 P2 · 沙盒错误提示试用耗尽并转存失败对话

- **复现。** 打开沙盒 AI 面板，未使用就提示试用耗尽、离开后丢稿，已登录用户也看到登录提示。主题快捷操作、命令搜索及 Pitch 还提供不可执行的 AI 指令。在 `9397c39` 的本地 Worker/D1 上，主动保存后除一次导图 PUT 外还发出一次聊天 POST，重开可见指令和失败回复。未发现未经点击上传的证据。
- **修复。** [#403](https://github.com/Xiejiayun/loomind/pull/403) 移除只会拒绝请求的沙盒服务。可编辑的沙盒用 `aiHandoff` 区分游客登录和已登录用户保存，只转存导图。保留旧暂存聊天的兼容读取、命令搜索、只读历史和普通工作区 AI。
- **合并前。** 新增三个沙盒场景在 `6d3c364` 双端 6/6 复现。修复后本地 Worker/D1 各写入一次导图、零次聊天，刷新前后历史为空。相关浏览器回归 150/150；十种语言、两种身份和两种引擎检查窄屏保存入口 40/40；最终构建加上工作区模拟提问的正向对照，三轮 24/24。各批有重叠，不合计。
- **最终提交。** `72b4159` 通过 lint、类型检查、构建、14 项 MCP、SDK 打包安装与 Chromium 消费验证。单测原样重跑 2,151/2,151，首次异常见[环境问题](QUALITY_AUDIT_2026-12-21_OPEN.md#仍需关注的环境问题)。[PR CI](https://github.com/Xiejiayun/loomind/actions/runs/51725630687) 三项及[分支 E2E](https://github.com/Xiejiayun/loomind/actions/runs/51725691740) 首轮通过，后者 755 通过、23 跳过。
- **批准与发布。** 2026-12-26，用户对合并并自动上线 #403 的提议回复「合并」，仅授权该项，`production` 当时无必需审核人。北京时间 14:41 squash 合入 [`bbec664f3c6120433df968cc170a9be40a45d88b`](https://github.com/Xiejiayun/loomind/commit/bbec664f3c6120433df968cc170a9be40a45d88b)，父提交为 `7bcfe63`，文件树与受测提交相同。[生产工作流](https://github.com/Xiejiayun/loomind/actions/runs/51910620858)首轮通过复用 CI、构建与主线复核、D1 恢复点及迁移、域名与 API 检查。14:46 确认 Worker `a410ca00-e023-4412-bfd2-28c5dc33a8ba` 的提交标记匹配，独占当时 100% 流量，前版对应 #400。
- **上线复核。** Chromium、WebKit 分别检查 1440 px 桌面和 320 / 390 px 窄屏。四组均有正确的游客保存入口，无聊天输入框或试用耗尽提示。桌面验证首页进入沙盒、主题操作、命令搜索与本地编辑后直接刷新；窄屏验证半屏、全屏切换及关闭。只观察到会话 GET，无生产导图写入或模型调用。半屏内画布是否仍可操作另行跟踪。

## 主线浏览器回归

表内数字按 **通过 / 失败 / 跳过** 排列。移动矩阵包含 Chromium 320 与 WebKit 390 项目及个别覆盖桌面视口的交互用例；桌面为两种引擎的 Pitch 图表矩阵。每轮的 23 个跳过项来自 [Pitch 图表测试](../apps/web/e2e/pitch-charts.spec.ts)按视口及浏览器分工，不算通过。

| 基线 / 运行 | 移动矩阵 | 桌面图表 | 结论 |
| --- | ---: | ---: | --- |
| `e0061eb` 本地 | 485 / 1 / 14 | 13 / 0 / 9 | WebKit 的 `pitch-density.spec.ts` 一次点击等待稳定超时；原样重复 3/3 通过。未据此更改断言或认定产品已修复。 |
| [`0f9bcf5`](https://github.com/Xiejiayun/loomind/actions/runs/50816140767) | 487 / 1 / 14 | 13 / 0 / 9 | 发现取消拖动后选错工作区，依据轨迹提交 #345。 |
| [`5907505`](https://github.com/Xiejiayun/loomind/actions/runs/50820398282) | 488 / 0 / 14 | 13 / 0 / 9 | 首轮 4/8 分片安装依赖超时；单独重跑该作业后全套通过。 |
| [`a7c888d`](https://github.com/Xiejiayun/loomind/actions/runs/50830647020) | 488 / 0 / 14 | 13 / 0 / 9 | 首轮完成，合计 501 通过、23 跳过。 |
| [`f3bf3cc`](https://github.com/Xiejiayun/loomind/actions/runs/50856997126) | 487 / 1 / 14 | 13 / 0 / 9 | [WebKit 导入 Excel 后刷新中断](https://github.com/Xiejiayun/loomind/actions/runs/50856997126/job/156968944293)。旧用例本地原样复跑 3/3 通过；控制编辑器资源的返回时机后，复现另一次自动刷新打断用户导航，后由 #367 修复。 |
| [`0151eb8`](https://github.com/Xiejiayun/loomind/actions/runs/50867233143) | 488 / 0 / 14 | 13 / 0 / 9 | 8 个分片及两种桌面引擎首次完成，包含 #368 的新断言。当时尚不含 #367。 |
| [`133d3bb`](https://github.com/Xiejiayun/loomind/actions/runs/50880931772) | 488 / 0 / 14 | 13 / 0 / 9 | #373 合并后，8 个分片和两种桌面引擎均在第一次运行时完成，合计 501 通过、0 失败、23 跳过。 |
| [`96fae1e`](https://github.com/Xiejiayun/loomind/actions/runs/50908875312) | 488 / 0 / 14 | 13 / 0 / 9 | 含 #377 的跨浏览器共享图片检查。首次完成，合计 501 通过、0 失败、23 跳过。预览代理仍有 5 次连接被拒绝，见[环境问题](QUALITY_AUDIT_2026-12-21_OPEN.md#仍需关注的环境问题)。 |
| [`3c20783`](https://github.com/Xiejiayun/loomind/actions/runs/50929088178) | 490 / 0 / 14 | 13 / 0 / 9 | #380 新增两种引擎的预览隔离测试。首次完成，合计 503 通过、0 失败、23 跳过。无连接被拒绝；除 4 次预期探测外，另有 4 次导图请求未匹配夹具。 |
| [`8ac60c7`](https://github.com/Xiejiayun/loomind/actions/runs/50934531755) | 490 / 0 / 14 | 13 / 0 / 9 | 含 #381 的卡片导航与同步检查。8/8 分片首次在安装依赖时超时，单独重跑该作业后全部完成，合计 503 通过、0 失败、23 跳过。另在本地验证同一分片 63/63，不重复计数。 |
| [`a5c721f`](https://github.com/Xiejiayun/loomind/actions/runs/50939584747) | 490 / 0 / 14 | 13 / 0 / 9 | 首版审核报告 #382 合并后，首次完成。PDF.js 记录 4 次标准字体告警；复查导出用例后发现 #384。 |
| [`26ef376`](https://github.com/Xiejiayun/loomind/actions/runs/50954452403) | 489 / 1 / 14 | 13 / 0 / 9 | #384 后未见标准字体告警。首轮 [Chromium 排序失败](https://github.com/Xiejiayun/loomind/actions/runs/50954452403/job/157301984930)，保持代码不变，单独复跑该分片 63/63，整套最终为 503 通过、23 跳过。产品修复见 [#386](https://github.com/Xiejiayun/loomind/pull/386)。 |
| [`0268f09`](https://github.com/Xiejiayun/loomind/actions/runs/50958666328) | 490 / 0 / 14 | 13 / 0 / 9 | 含 #385。八个移动分片和两个桌面项目首次完成；预览只记录隔离用例预期的 4 次探测。 |
| [`9863dbb`](https://github.com/Xiejiayun/loomind/actions/runs/50986762074) | 490 / 0 / 14 | 13 / 0 / 9 | 含 #392。八个移动分片和两个桌面项目首轮完成，除 4 次预期探测外，5/8、6/8 分片各有一次导图 GET 未匹配夹具。 |
| [`178aa0e`](https://github.com/Xiejiayun/loomind/actions/runs/50990160314) | 490 / 0 / 14 | 13 / 0 / 9 | 含 #393。十个项目或分片均首轮完成，除 4 次预期探测外，6/8 分片另有一次导图 GET 未匹配夹具。 |
| [`f2ad652`](https://github.com/Xiejiayun/loomind/actions/runs/50998595589) | 490 / 0 / 14 | 13 / 0 / 9 | 含 #394。八个移动分片和两个桌面项目首轮完成，除 4 次预期探测外，7/8 分片另有一次导图 GET 未匹配夹具。 |
| [`d908bbd`](https://github.com/Xiejiayun/loomind/actions/runs/51388992235) | 726 / 0 / 14 | 13 / 0 / 9 | 38 项全部合并后的主线。八个移动分片及桌面 Chromium（9 / 0 / 2）、WebKit（4 / 0 / 7）首轮通过，无重跑。除 4 次预期探测外，[6/8 分片](https://github.com/Xiejiayun/loomind/actions/runs/51388992235/job/158779010497) 另有 2 次导图 GET 未匹配夹具。 |
| [`a1c68c4`](https://github.com/Xiejiayun/loomind/actions/runs/51397474008) | 726 / 0 / 14 | 13 / 0 / 9 | #398 后首轮[安装超时](https://github.com/Xiejiayun/loomind/actions/runs/51397474008/job/158808326338)，重跑失败作业后完成。除 4 次预期探测外，另有 3 次导图 GET 未匹配夹具。 |
| [`e6a2e5b`](https://github.com/Xiejiayun/loomind/actions/runs/51711491164) | 734 / 0 / 14 | 13 / 0 / 9 | #397 新增双端 8 项焦点检查。首轮 747 通过；另有 2 次导图 GET、1 次工作区 GET 未匹配夹具。 |
| [`cc7eb22`](https://github.com/Xiejiayun/loomind/actions/runs/51715533653) | 734 / 0 / 14 | 13 / 0 / 9 | #399 切换预装镜像。十组首轮完成，另有 1 次导图 GET 未匹配夹具。 |
| [`6d3c364`](https://github.com/Xiejiayun/loomind/actions/runs/51720736797) | 734 / 0 / 14 | 13 / 0 / 9 | #401 加强模板导航检查。十组首轮通过，没有不稳定或未运行用例；4 次预期探测外，[5/8 分片](https://github.com/Xiejiayun/loomind/actions/runs/51720736797/job/159886811345)另有 1 次导图 GET 未匹配夹具。 |
| [`7bcfe63`](https://github.com/Xiejiayun/loomind/actions/runs/51723175026) | 734 / 0 / 14 | 13 / 0 / 9 | #402 报告合入后十组首轮通过。除 4 次预期探测外，6/8 分片另有 2 次导图 GET 未匹配夹具。 |
| [`bbec664`](https://github.com/Xiejiayun/loomind/actions/runs/51910633906) | 742 / 0 / 14 | 13 / 0 / 9 | #403 新增沙盒与工作区检查。十组首轮通过，无不稳定或未运行用例。除 4 次预期探测外，[5/8](https://github.com/Xiejiayun/loomind/actions/runs/51910633906/job/160495168283)、[6/8](https://github.com/Xiejiayun/loomind/actions/runs/51910633906/job/160495168312) 分片各有 1、2 次导图 GET 未匹配夹具。 |

## 如何复核

使用独立工作树、独立 `LOOMIND_PORT_OFFSET` 和冻结锁文件。先构建，再运行浏览器，避免在测试读取资源时重写同一份 `dist`。完整主线使用 `gh workflow run e2e-manual.yml --ref main`，按运行的 `headSha` 归档，不能以分支绿灯代替主线。失败先检查截图和 `trace.zip`；本地路径为 `.tmp/mobile-tests`，Actions 诊断附件保留七天。

本地 Worker/D1、夹具、模拟流及已安装 SDK 的测试不等于线上验证。本报告不覆盖真实第三方登录、线上模型可用性或生产域名的跨设备验收，也不改写[此前的历史审核](QUALITY_AUDIT_RESOLVED.md)。
