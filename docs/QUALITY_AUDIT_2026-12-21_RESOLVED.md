# 主线质量审核 · 已解决问题（2026-12-21 起）

本轮从 `e0061eb` 开始，逐次获取最新 `origin/main`。截至 2026-12-22 的 `f2ad652`，**已合并 14 项 P2 修复：12 项浏览器用例、1 项测试端口校验、1 项预览隔离**。本轮没有产品代码合入主线，也没有发布到生产环境。产品缺陷及各分支的验证结果见[未关闭清单](QUALITY_AUDIT_2026-12-21_OPEN.md)。报告本身不计入修复数。

`f2ad652` 的[主线 E2E](https://github.com/Xiejiayun/loomind/actions/runs/50998595589)首次运行 **503 通过、0 失败、23 项按设计跳过**。这不代表未合并修复已经在主线生效。例如，#386 的键盘排序故障在 `26ef376` 的主线运行中出现，原样重跑就能通过；因此需要独立的可重复回归用例。

## 分级与范围

本轮确认 52 个独立问题：P1 共 14 项，P2 共 37 项，P3 共 1 项。仅把修复已合入 `main` 的问题计为已解决。其余 38 项产品修复均有独立 PR，仍需生产部署授权、逐项同步与复验。

| 级别 | 判断依据 |
| --- | --- |
| P0 | 主流程大面积不可用，或有已证实的不可恢复数据损坏。 |
| P1 | 正常操作即可误删、改错对象、意外提交或遗失输入。能撤销不代表可以忽略。 |
| P2 | 功能受限、导航不可达、可测量的性能退化，或测试可能漏报、误报关键行为。 |
| P3 | 不阻塞操作的局部文案、显示或一致性问题。 |

审查覆盖窄屏与桌面操作、键盘与焦点、工作表及大纲、查找替换与撤销、游客和登录草稿、分享协作与通知、AI 历史加载、Pitch 排序、PDF 导出、首屏资源、富文本算法和 E2E 可靠性。代码维护以收敛重复状态和消除已复现的竞态为主，不做无关重排。按根因计数，不按失败浏览器数计数。未复现 P0，不代表没有其他缺陷。

## 已合并修复

| 级别 / PR | 原问题与证据 | 修改及验证 |
| --- | --- | --- |
| P2 [#343](https://github.com/Xiejiayun/loomind/pull/343) · `0f9bcf5` | 离线协作测试接受富文本或纯文本任一输入框，整条路径即使从未运行也可通过。 | 分别预热富文本和阻断编辑器资源，断网编辑，校验纯文本提示、增量被裁剪后的重连、两端收敛和全新上下文重开。本地 Worker/D1、相反引擎的协作者，4/4 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50815245037) |
| P2 [#345](https://github.com/Xiejiayun/loomind/pull/345) · `5907505` | [主线失败轨迹](https://github.com/Xiejiayun/loomind/actions/runs/50816140767/job/156827144078)显示：取消拖动后在 200 ms 回弹中测量 Work，纵坐标由 447.5 变为 391.4，下一次实际拖动 Design。 | 等拖动和行动画结束，定位目标后再从实时源元素起拖。保留取消、落点、顺序、持久化和导航断言。两种引擎各重复五轮，共 20/20 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50819478585) |
| P2 [#351](https://github.com/Xiejiayun/loomind/pull/351) · `a7c888d` | 游客试用测试只检查首屏的部分 API 和非空存储键。漏掉编辑中的云端请求、工作区初始化、邀请，以及登录交接内容丢失。 | 触摸新增并提交唯一标题，跟踪到登录页；仅放行会话查询和登录页挑战请求。校验暂存及本地文档的 schema、完整相等性、标题和返回地址。专项 2/2，整组 32/32 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50829660357) |
| P2 [#363](https://github.com/Xiejiayun/loomind/pull/363) · `f3bf3cc` | 浏览器虚拟时钟安装后仍在走时，暂停到安装瞬间可能抛出 `Cannot fast-forward to the past`，在真正测试输入法、失焦或首页回放之前就失败。 | 将安装时间提前一秒，保留原暂停时刻。双端旧版引入 75 ms 调度间隔即可复现；修复后与目标时间相差 0 ms。相关 22/22、重复 12/12 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50855433941) |
| P2 [#368](https://github.com/Xiejiayun/loomind/pull/368) · `0151eb8` | Excel 导入测试只等到上传成功就刷新，没有证明首次渲染和同步完成，也没确认重开的是同一张图。 | 真实刷新前后都核对网址中的上传 ID、画布标注的 151 个主题及同步状态，保留取消零写入、两张表、150 行、单元格值、备注、筛选及 Worker 回读结果。双端重复 10/10，Excel 和 XMind 合计 14/14。未解决加载中断的产品问题 [#367](https://github.com/Xiejiayun/loomind/pull/367)。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50866037313) |
| P2 [#373](https://github.com/Xiejiayun/loomind/pull/373) · `133d3bb` | 偏移量 `1803` 生成浏览器禁止访问的预览端口 `6000`。12 个用例都没到页面，Chromium 报 `ERR_UNSAFE_PORT`，WebKit 等待导航超时。 | 两套 Playwright 配置在启动前校验预览范围内的 12 个受限端口，报明偏移量、端口和更换建议。不改其他调用或 D1 路径。旧版回归测试先失败，修后脚本 60/60；合法偏移量下移动 2/2、桌面 4/4 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50879920064) |
| P2 [#377](https://github.com/Xiejiayun/loomind/pull/377) · `96fae1e` | 成员接受邀请后立即开始校验图片。一次跨浏览器轨迹显示，超过 1 MiB 的导图请求在断言开始 4,784 ms 后才发出，读取耗时 1,498 ms，图片解码前就已超时。 | 接受邀请和刷新前监听该图的非条件 GET，要求状态 200 并等响应完成，再核对宽度和字节摘要。保留评论隔离、访客和撤销断言，不改时限。临时延迟 5.3 秒后转给真实本地 Worker/D1，旧版失败，修后双端 2/2；共享和存储相关 10/10。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50907761675) |
| P2 [#380](https://github.com/Xiejiayun/loomind/pull/380) · `3c20783` | Playwright 静态预览继承开发环境的 `/api` 代理。临时监听独立开发端口时，未匹配夹具的 GET、POST 都被转发，两种引擎的回归用例都收到监听器返回的 418。 | 静态预览使用独立配置，缺少构建产物立即报错。未匹配请求在本地返回 501 `UNHANDLED_FIXTURE_API`，只记录方法与首段资源。修后移动项目 18/18、桌面图表专项 4/4，监听器收到 0 次请求；另验开发代理、SPA 路由和真实本地 Worker/D1。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50928178131) |
| P2 [#381](https://github.com/Xiejiayun/loomind/pull/381) · `8ac60c7` | 个人库卡片测试点击缩略图后只检查网址。原夹具缺协作检查点，两种引擎虽能显示根和子主题，实际都停在“未同步”。新增同步断言后两端均失败。 | 改由本地 Worker/D1 创建导图，保留缩略图内容、分享不跳转、点击区域及原图 ID 检查，新增画布根、子主题可见和同步完成断言。两端轨迹确认预览读取、实时读取、检查点写入和协作拉取均为 200。重复 8/8、整组 16/16 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50933660724) |
| P2 [#384](https://github.com/Xiejiayun/loomind/pull/384) · `26ef376` | 缓存命中和字体加载失败后重试的 PDF 导出只检查下载事件。把保存结果换成 28 字节的损坏文件，两个引擎的四个旧用例仍全部通过。 | 逐份解析实际下载结果，核对页数、文字、两种字重的中文字体及嵌入数据。测试读取器使用本地标准字体。四个损坏样本全部被拒，真实导出重复 12/12 通过。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50953680643) |
| P2 [#385](https://github.com/Xiejiayun/loomind/pull/385) · `0268f09` | 登录重定向用例在工作区初始化返回 503、或会话确认前提前请求 `/api/workspace/bootstrap` 时仍会通过。旧检查遗漏了单数路径和导图内容。 | 导航前开始跟踪请求，校验会话确认前零工作区读取，跳转后核对最近导图标题、目标链接、缩略图解码及没有错误提示。拒绝原 8 个反例及 4 个快照失败反例。整组 32/32、复跑 24/24；12 份登录轨迹均确认会话、初始化及读图成功。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50958026868) |
| P2 [#392](https://github.com/Xiejiayun/loomind/pull/392) · `9863dbb` | 冷启动重试只检查整图写入，未观察协作增量。临时在首次读图前或首次在线上报中加入模拟增量，旧用例两端 4/4 误通过。这不是产品发生误写的证据。 | 导航前监听目标图的协作请求，区分在线上报与内容写入，等到恢复后活动表的视口上报再检查。增加视口帧反例后，6 个模拟写入全部被拒。整组 10/10；单项重复 8/8，逐份轨迹均有两次状态上报、一次视口、零增量。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50985924925) |
| P2 [#393](https://github.com/Xiejiayun/loomind/pull/393) · `178aa0e` | 来源简报的 5 秒内容断言包含建图及读历史的耗时。组合测试中生成请求在第 5,093 ms 才发出，退出用例还没开始注销就超时。临时延迟历史读取 5.4 秒再交给本地 Worker/D1，旧版双端均复现，随后主题正常出现。 | 创建前监听首次生成请求，要求 HTTP 200 并等模拟流结束，再做原来的内容检查。不改变时限或注销断言。整组 12/12、同样延迟 2/2，14 份轨迹确认响应先于内容检查。两个 503 和两个有响应但缺主题的反例均被拒。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50989491376) |
| P2 [#394](https://github.com/Xiejiayun/loomind/pull/394) · `f2ad652` | 第二个窗口打开已保存的决策图，读图请求在内容断言开始后 4,751 ms 才发出，耗时 313 ms。用例在并发编辑前就超时。延迟读取 5.4 秒，两端均复现，随后主题正常出现。 | 导航前监听该页目标图的实时检查点 GET，确认 200 和响应完成，再按原时限检查标题。覆盖简报冻结、手工编辑和缺失资料恢复。整组 12/12、同样延迟 2/2；8 份轨迹确认顺序。两端分别拒绝 503 和返回其他导图的 200 响应。[CI](https://github.com/Xiejiayun/loomind/actions/runs/50997957718) |

上述每项均独立提交并 squash 合并，最终通过本地 lint、类型检查、2,112 个单测和构建。#368 首次单测的短词查询超时及原样复测见[环境问题](QUALITY_AUDIT_2026-12-21_OPEN.md#仍需关注的环境问题)。#373 修改端口脚本及测试、Playwright 配置和 README；#380 修改测试预览配置、回归用例和 README；其余只修改 `apps/web/e2e/`，均不触发生产发布。PR 的 CI 与手动浏览器矩阵是两类不同证据。

## 主线浏览器回归

表内数字按 **通过 / 失败 / 跳过** 排列。移动矩阵包含 Chromium 320 与 WebKit 390 项目及个别覆盖桌面视口的交互用例；桌面为两种引擎的 Pitch 图表矩阵。每轮的 23 个跳过项来自 [Pitch 图表测试](../apps/web/e2e/pitch-charts.spec.ts)按视口及浏览器分工，不算通过。

| 基线 / 运行 | 移动矩阵 | 桌面图表 | 结论 |
| --- | ---: | ---: | --- |
| `e0061eb` 本地 | 485 / 1 / 14 | 13 / 0 / 9 | WebKit 的 `pitch-density.spec.ts` 一次点击等待稳定超时；原样重复 3/3 通过。未据此更改断言或认定产品已修复。 |
| [`0f9bcf5`](https://github.com/Xiejiayun/loomind/actions/runs/50816140767) | 487 / 1 / 14 | 13 / 0 / 9 | 发现取消拖动后选错工作区，依据轨迹提交 #345。 |
| [`5907505`](https://github.com/Xiejiayun/loomind/actions/runs/50820398282) | 488 / 0 / 14 | 13 / 0 / 9 | 首轮 4/8 分片安装依赖超时；单独重跑该作业后全套通过。 |
| [`a7c888d`](https://github.com/Xiejiayun/loomind/actions/runs/50830647020) | 488 / 0 / 14 | 13 / 0 / 9 | 首轮完成，合计 501 通过、23 跳过。 |
| [`f3bf3cc`](https://github.com/Xiejiayun/loomind/actions/runs/50856997126) | 487 / 1 / 14 | 13 / 0 / 9 | [WebKit 导入 Excel 后刷新中断](https://github.com/Xiejiayun/loomind/actions/runs/50856997126/job/156968944293)。旧用例本地原样复跑 3/3 通过；控制编辑器资源的返回时机后，复现另一次自动刷新打断用户导航。产品问题列入未关闭清单。 |
| [`0151eb8`](https://github.com/Xiejiayun/loomind/actions/runs/50867233143) | 488 / 0 / 14 | 13 / 0 / 9 | 8 个分片及两种桌面引擎首次完成，包含 #368 的新断言。未包含待合并的产品修复。 |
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

## 如何复核

使用独立工作树、独立 `LOOMIND_PORT_OFFSET` 和冻结锁文件。先构建，再运行浏览器，避免在测试读取资源时重写同一份 `dist`。完整主线使用 `gh workflow run e2e-manual.yml --ref main`，按运行的 `headSha` 归档，不能以分支绿灯代替主线。失败先检查截图和 `trace.zip`；本地路径为 `.tmp/mobile-tests`，Actions 诊断附件保留七天。

本地 Worker/D1、夹具、模拟流及已安装 SDK 的测试不等于线上验证。本报告不覆盖真实第三方登录、线上模型可用性或生产域名的跨设备验收，也不改写[此前的历史审核](QUALITY_AUDIT_RESOLVED.md)。
