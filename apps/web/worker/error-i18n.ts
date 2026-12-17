import { DRAFT_SIZE_ERROR } from "../src/drafts/shared.js";

export type WorkerLocale = "zh" | "en";

const EN_ERRORS: Readonly<Record<string, string>> = {
  "请求方法不支持。": "Method not allowed.",
  "接口不存在。": "Endpoint not found.",
  "服务暂不可用，请稍后重试。": "Service temporarily unavailable. Please try again later.",
  "云存储尚未连接。": "Cloud storage is not connected.",
  "账号登录尚未配置。": "Account sign-in is not configured.",
  "请从已配置的 Loomind 站点重试。": "Please retry from the configured Loomind site.",
  "请求必须使用 JSON。": "Request must use JSON.",
  "缺少请求内容。": "Request body is missing.",
  "无效的 JSON。": "Invalid JSON.",
  "请求过大。": "Request body is too large.",
  "请求体过大。": "Request body is too large.",
  "请求体无效。": "Invalid request body.",
  "命令请求过大。": "Command request is too large.",
  "分享设置过大。": "Share settings payload is too large.",
  "评论内容过大。": "Comment content is too large.",
  "登录请求过大。": "Sign-in request is too large.",
  "缺少或无效的登录凭证。": "Missing or invalid sign-in credentials.",
  "暂时无法验证人机挑战，请稍后重试。": "Unable to verify human check right now. Please retry.",
  "人机验证失败或已过期，请重新验证。": "Human verification failed or expired. Please try again.",
  "Google 登录凭证无效或已过期，请重新登录。": "Google sign-in credential is invalid or expired. Please sign in again.",
  "暂时无法向 Google 验证身份，请稍后重试。": "Unable to verify identity with Google right now. Please retry.",
  "登录请求已过期，请重试。": "Sign-in session expired. Please try again.",
  "登录已过期，请重新登录后同步。": "Session expired. Please sign in again to sync.",
  "账号已切换，请刷新页面后重试。": "Account changed. Please refresh and try again.",
  "导图 ID 无效。": "Invalid mind map ID.",
  "导图不存在或无权访问。": "Mind map not found or access denied.",
  "导图不存在或无权删除。": "Mind map not found or you cannot delete it.",
  "导图不存在或无权分享。": "Mind map not found or you cannot share it.",
  "导图不存在或无权移动。": "Mind map not found or you cannot move it.",
  "导图不存在。": "Mind map not found.",
  "回收站中未找到该导图或无权恢复。": "Mind map not found in trash or you cannot restore it.",
  "导图或历史版本不可用，或无权标记里程碑。": "Mind map or revision is unavailable, or you cannot mark a milestone.",
  "导图在写入期间被其他端修改，请重试。": "The mind map was modified elsewhere during write. Please retry.",
  "导图文档格式无效。": "Invalid mind map document format.",
  "请先登录后查看反向引用。": "Please sign in to view backlinks.",
  "请先登录后查看账户方案与用量。": "Please sign in to view account entitlements and usage.",
  "请先登录后检索知识库。": "Please sign in to search the knowledge base.",
  "请先登录后管理 API 密钥。": "Please sign in to manage API tokens.",
  "密钥 ID 无效。": "Invalid API token ID.",
  "请输入 API 密钥名称（1–64 字符）。": "Please enter an API token name (1–64 characters).",
  "API 密钥无效或已撤销。": "API token is invalid or revoked.",
  "当前 API 密钥仅具备只读权限。": "This API token has read-only access.",
  "未找到该 API 密钥或已撤销。": "API token not found or already revoked.",
  "请提供 ops 命令数组。": "Please provide an ops command array.",
  "包含无效的导图命令。": "Contains an invalid mind map command.",
  "命令执行结果未通过不变量校验。": "Command result failed document invariant validation.",
  "setTitle 缺少 targetTopicId 或 title。": "setTitle requires targetTopicId and title.",
  "addChildren 缺少 targetTopicId 或 items。": "addChildren requires targetTopicId and items.",
  "setNote 缺少 targetTopicId 或 markdown。": "setNote requires targetTopicId and markdown.",
  "没有回复评论的权限。": "You do not have permission to reply to comments.",
  "讨论不存在或已解决。": "Discussion not found or already resolved.",
  "请先读取云端版本。": "Please read the cloud version first.",
  "仅新建导图时可指定有效的工作空间 ID。": "A valid workspace ID can only be specified when creating a new mind map.",
  "没有在该工作空间新建导图的权限。": "You do not have permission to create mind maps in this workspace.",
  "没有编辑该导图的权限。": "You do not have permission to edit this mind map.",
  "协作快照请求无效。": "Invalid collaboration checkpoint request.",
  "初始协作快照的游标必须为零。": "Initial collaboration checkpoint cursor must be zero.",
  "请重新读取协作快照。": "Please reload the collaboration checkpoint.",
  "导图格式无效，未写入云端。": "Invalid mind map format; cloud copy was not modified.",
  "导图层级过深，未写入云端。": "Mind map nesting is too deep; cloud copy was not modified.",
  "另一处已修改云端草稿，未覆盖任何云端内容。": "The cloud draft was modified elsewhere; no cloud content was overwritten.",
  "版本号无效。": "Invalid revision number.",
  "导图或历史版本不可用。": "Mind map or revision history is unavailable.",
  "云端导图数据不完整，请保留本机副本并重试。": "Cloud mind map data is incomplete. Keep your local copy and retry.",
  "协作快照格式无效。": "Invalid collaboration checkpoint format.",
  "协作快照超过大小限制。": "Collaboration checkpoint exceeds the size limit.",
  "协作快照编码无效。": "Invalid collaboration checkpoint encoding.",
  "无效的协作房间。": "Invalid collaboration room.",
  "协作历史已更新，请同步云端版本。": "Collaboration history has changed. Please sync with the cloud version.",
  "协作同步数据过大。": "Collaboration sync payload is too large.",
  "协作同步请求无效。": "Invalid collaboration sync request.",
  "无效的协作者标识。": "Invalid collaborator identifier.",
  "只读协作者不能提交编辑更新。": "Read-only collaborators cannot submit edits.",
  "无效的 CRDT 更新数据。": "Invalid CRDT update payload.",
  "请先登录后查看评论。": "Please sign in to view comments.",
  "请先登录后查看通知。": "Please sign in to view notifications.",
  "请先登录后查看协作者列表。": "Please sign in to view collaborators.",
  "评论请求过大。": "Comment request is too large.",
  "评论请求无效。": "Invalid comment request.",
  "讨论编号无效。": "Invalid discussion ID.",
  "讨论不存在或已移除。": "Discussion not found or removed.",
  "只能编辑自己发表的评论。": "You can only edit your own comments.",
  "只能删除自己的评论，或由导图所有者删除。": "Only the comment author or mind map owner can delete this comment.",
  "只有所有者可以更改评论权限。": "Only the owner can change comment permissions.",
  "评论权限设置无效。": "Invalid comment permission setting.",
  "只有编辑者和所有者可以处理讨论。": "Only editors and owners can resolve discussions.",
  "讨论状态无效。": "Invalid discussion state.",
  "所有者尚未允许查看者发表评论。": "The owner has not enabled comments for viewers.",
  "讨论已解决或权限已更改，请刷新后重试。": "Discussion is resolved or permissions changed. Please refresh and retry.",
  "节点或工作表编号无效。": "Invalid topic or sheet ID.",
  "请先将该节点保存到云端，再发起讨论。": "Save this topic to the cloud before starting a discussion.",
  "导图或权限已更改，请刷新后重试。": "Mind map or permissions changed. Please refresh and retry.",
  "分享链接未启用或已撤销。": "Share link is disabled or revoked.",
  "分享链接已过期。": "Share link has expired.",
  "分享到期时间格式无效。": "Invalid share expiration date.",
  "固定版本号无效。": "Invalid pinned revision number.",
  "指定的历史版本不存在，无法固定。": "The specified revision does not exist and cannot be pinned.",
  "公开引文披露策略无效。": "Invalid public citation disclosure policy.",
  "复制权限设置无效。": "Invalid copy permission setting.",
  "请先登录后再复制到我的工作区。": "Please sign in before copying to your workspace.",
  "所有者未允许复制此公开简报。": "The owner has not enabled copying for this public brief.",
  "只有工作空间所有者可以邀请编辑者。": "Only the workspace owner can invite editors.",
  "只有工作空间所有者可以转让所有权。": "Only the workspace owner can transfer ownership.",
  "不能将工作空间所有权转让给自己。": "You cannot transfer workspace ownership to yourself.",
  "目标账号不是该工作空间成员。": "The target user is not a member of this workspace.",
  "工作空间所有权已变更，请刷新后重试。": "Workspace ownership has changed. Please refresh and retry.",
  "If-Match 版本号格式无效。": "Invalid If-Match revision header format.",
  "版本不匹配，云端导图已更新，请重新读取后重试。": "Revision mismatch: the cloud mind map has been updated. Reload and retry.",
  "当前有活跃协作者正在编辑该导图，为避免覆盖实时协作会话，请稍后重试或携带 force: true。": "Active collaborators are currently editing this mind map. Retry shortly or pass force: true.",
  "该分享需要访问密码。": "This shared link requires a password.",
  "密码尝试次数过多，请稍后再试。": "Too many password attempts. Please try again later.",
  "该分享仅供查看。": "This shared link is read-only.",
  "请先登录后管理分享。": "Please sign in to manage sharing.",
  "分享资源无效。": "Invalid share resource.",
  "资源不存在或无权分享。": "Resource not found or you cannot share it.",
  "分享请求过大。": "Share request is too large.",
  "分享权限无效。": "Invalid share role.",
  "邀请 ID 无效。": "Invalid invite ID.",
  "邀请不存在或无权撤销。": "Invite not found or you cannot revoke it.",
  "邀请不存在或已过期。": "Invite not found or has expired.",
  "请先登录后接受邀请。": "Please sign in to accept this invite.",
  "请先登录后查看邀请。": "Please sign in to view invitations.",
  "请输入有效的邮箱地址。": "Please enter a valid email address.",
  "不能向自己发送邀请。": "You cannot invite yourself.",
  "该账号已是成员，可直接在成员列表中调整权限。": "This account is already a member. Update their role in the members list.",
  "该资源的待接受账号邀请已达上限，请先撤回旧邀请。": "Pending account invitations limit reached for this resource. Revoke an existing invitation first.",
  "待接受的账号邀请数量过多，请稍后再试。": "Too many pending invitations. Please try again later.",
  "该资源的有效邀请链接已达上限，请先撤销旧链接。": "Active share link limit reached for this resource. Revoke an existing link first.",
  "有效邀请链接数量过多，请先撤销旧链接。": "Too many active share links. Revoke an existing link first.",
  "成员标识无效。": "Invalid member identifier.",
  "成员管理请求过大。": "Member management request is too large.",
  "成员管理参数无效。": "Invalid member management parameters.",
  "成员权限无效。": "Invalid member role.",
  "成员不存在或无权修改权限。": "Member not found or you cannot update their role.",
  "成员不存在或无权移除。": "Member not found or you cannot remove them.",
  "请先登录后访问工作空间。": "Please sign in to access workspaces.",
  "工作区排序过长。": "Workspace order payload is too large.",
  "工作区排序无效。": "Invalid workspace order.",
  "工作区列表已更改，请刷新后重试。": "Workspace list changed. Please refresh and retry.",
  "工作空间名称过长。": "Workspace name is too long.",
  "工作空间名称须为 1 至 80 个字符。": "Workspace name must be between 1 and 80 characters.",
  "工作空间 ID 无效。": "Invalid workspace ID.",
  "工作空间不存在或无权访问。": "Workspace not found or access denied.",
  "工作空间不存在或无权修改。": "Workspace not found or you cannot rename it.",
  "工作空间不存在或无权删除。": "Workspace not found or you cannot delete it.",
  "未加入该工作空间或你是所有者。": "You are not a member of this workspace or you are its owner.",
  "没有向该工作空间添加导图的权限。": "You do not have permission to add mind maps to this workspace.",
  "模板不存在。": "Template not found.",
  "只有该工作空间的编辑者可以管理模板或创建副本。": "Only workspace editors can manage templates or create copies.",
  "无效的来源导图。": "Invalid source mind map.",
  "工作空间已保存 50 个模板，请先删除旧模板。": "This workspace already has 50 templates. Delete an old template first.",
  "未找到该工作空间内已保存的导图。": "Saved mind map not found in this workspace.",
  "模板不存在或无权创建副本。": "Template not found or you cannot create a copy.",
  "只读协作者不能修改 AI 对话记录。": "Read-only collaborators cannot modify AI chat history.",
  "AI 对话数据过大。": "AI chat payload is too large.",
  "无效的 AI 对话请求体。": "Invalid AI chat request.",
  "缺少要保存的消息列表。": "Messages list is required.",
  "没有有效的消息可保存。": "No valid messages to save.",
  "无效的 AI 请求体。": "Invalid AI request body.",
  "当前仅支持已登录的 Pro AI 档位。": "Only the signed-in Pro AI tier is supported.",
  "不支持的 AI 意图类型。": "Unsupported AI intent.",
  "请提供有效的提问或节点快捷操作，提示词不能超过 2000 字。": "Please provide a valid prompt or topic shortcut (max 2,000 characters).",
  "AI 请求上下文过大（上限 64 KiB）。": "AI request context is too large (limit 64 KiB).",
  "AI 请求上下文过大（上限 128 KiB）。": "AI request context is too large (limit 128 KiB).",
  "AI 请求上下文过大（上限 256 KiB）。": "AI request context is too large (limit 256 KiB).",
  "指定的工作表不存在。": "Specified sheet does not exist.",
  "addChildren 单次最多支持 10 个子节点。": "addChildren supports at most 10 child items per operation.",
  "addChildren 包含无效的子节点项。": "addChildren contains an invalid child item.",
  "addChildren 子节点缺少有效的 title。": "addChildren child item is missing a valid title.",
  "addChildren 嵌套子节点层级或数量超出限制。": "addChildren nested children exceed depth or count limits.",
  "外链图片代理请求过于频繁，请稍后再试。": "Too many external image proxy requests. Please try again later.",
  "无效的演示生成请求参数（pitchPayload）。": "Invalid presentation generation payload (pitchPayload).",
  "演示生成意图与 stage 参数不匹配。": "Presentation generation intent does not match stage parameter.",
  "提示词不能超过 2000 字。": "Prompt cannot exceed 2,000 characters.",
  "今日演示故事板生成次数已达上限，明天自动重置。": "Daily presentation storyboard limit reached. It resets automatically tomorrow (UTC).",
  "演示故事板生成过于频繁，请稍后再试。": "Too many presentation storyboard requests. Please try again in a moment.",
  "今日演示证据缺口联网核验次数已达上限（6 次/日），明天自动重置。": "Daily web evidence-gap research limit reached (6/day). It resets automatically tomorrow (UTC).",
  "请先登录 Loomind 账号后继续使用 AI。": "Please sign in to your Loomind account to use AI.",
  "AI 服务暂不可用，请稍后重试。": "AI service is temporarily unavailable. Please try again later.",
  "服务暂时繁忙，请稍后重试。": "Service is temporarily busy. Please try again later.",
  "今日 AI 调用额度已达上限，明天自动重置。": "Daily AI quota reached. It resets automatically tomorrow (UTC).",
  "当前账户方案暂不可调用 AI，请检查账户状态。": "AI access is currently unavailable for your account plan. Please check your plan status.",
  "当前账户方案未启用 MCP / Agent API 访问权限。": "MCP / Agent API access is not enabled for your account plan.",
  "请先登录后管理订阅方案。": "Please sign in to manage your subscription plan.",
  "自助订阅结账尚未配置。": "Self-serve billing checkout is not configured yet.",
  "暂时无法连接支付服务，请稍后重试。": "Unable to reach the billing provider right now. Please try again later.",
  "暂时无法创建订阅结账会话，请稍后重试。": "Unable to start a checkout session right now. Please try again later.",
  "未找到关联的订阅账单记录。": "No billing customer record was found for this account.",
  "暂时无法打开订阅账单管理页面，请稍后重试。": "Unable to open the billing portal right now. Please try again later.",
  "支付回调签名密钥尚未配置。": "Billing webhook signing secret is not configured.",
  "Webhook 签名校验失败。": "Invalid webhook signature.",
  "请先登录后再注销账号。": "Please sign in before deleting your account.",
  "确认邮箱与当前登录账号不一致。": "Confirmation email does not match the signed-in account.",
  "Loomind MCP 使用无状态 HTTP POST JSON-RPC 传输。": "Loomind MCP uses stateless HTTP POST JSON-RPC transport.",
  [DRAFT_SIZE_ERROR]: "Mind map exceeds the cloud size limit.",
};

export function resolveRequestLocale(request: Request): WorkerLocale {
  const explicit = request.headers.get("X-Loomind-Locale")?.trim().toLowerCase();
  if (explicit) {
    if (explicit === "zh" || explicit.startsWith("zh-")) return "zh";
    return "en";
  }
  const accept = request.headers.get("Accept-Language")?.trim().toLowerCase();
  if (!accept) return "zh";
  const first = accept.split(",")[0]?.trim() ?? "";
  return first.startsWith("zh") ? "zh" : "en";
}

export function localizeWorkerError(message: string, locale: WorkerLocale): string {
  if (locale === "zh") return message;
  const direct = EN_ERRORS[message];
  if (direct) return direct;
  const reviewLen = /^评论须为 1–(\d+) 个字符。$/.exec(message);
  if (reviewLen) return `Comment must be between 1 and ${reviewLen[1]} characters.`;
  const sharePwLen = /^访问密码需为 (\d+)–128 位字符。$/.exec(message);
  if (sharePwLen) return `Share password must be between ${sharePwLen[1]} and 128 characters.`;
  const maxTokens = /^最多同时保留 (\d+) 个有效 API 密钥，请先撤销旧密钥。$/.exec(message);
  if (maxTokens) return `Up to ${maxTokens[1]} active API tokens are allowed. Revoke an older token first.`;
  const maxOps = /^单次请求最多支持 (\d+) 条命令。$/.exec(message);
  if (maxOps) return `At most ${maxOps[1]} commands are allowed per request.`;
  const unsupportedOp = /^不支持的 Agent 命令类型: (.+)$/.exec(message);
  if (unsupportedOp) return `Unsupported Agent command type: ${unsupportedOp[1]}`;
  return message;
}

export async function localizeErrorResponse(response: Response, locale: WorkerLocale): Promise<Response> {
  if (locale === "zh" || response.status < 400) return response;
  const contentType = response.headers.get("Content-Type") ?? "";
  if (!contentType.includes("application/json")) return response;
  try {
    const body = await response.clone().json() as Record<string, unknown>;
    if (!body || typeof body !== "object" || typeof body.error !== "string") return response;
    const translated = localizeWorkerError(body.error, locale);
    if (translated === body.error) return response;
    const headers = new Headers(response.headers);
    headers.delete("Content-Length");
    return new Response(JSON.stringify({ ...body, error: translated }), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return response;
  }
}
