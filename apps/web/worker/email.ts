export type InviteEmailDeliveryStatus = "sent" | "queued" | "in_app_only";

export interface SendDirectInviteEmailInput {
  toEmail: string;
  inviterEmail: string;
  resourceType: "workspace" | "mindmap";
  resourceName: string;
  role: "viewer" | "editor";
  origin: string;
  locale?: "zh" | "en";
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function stripHeaderControls(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").replaceAll("\0", "").trim();
}

export function isInviteEmailConfigured(env: Env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim() && env.EMAIL_FROM?.trim());
}

export async function sendDirectInviteEmail(
  env: Env,
  input: SendDirectInviteEmailInput,
): Promise<boolean> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim();
  if (!apiKey || !from) return false;

  const isZh = input.locale === "zh";
  const safeInviter = stripHeaderControls(input.inviterEmail);
  const safeName = stripHeaderControls(input.resourceName || (isZh ? "未命名" : "Untitled")).slice(0, 120);
  const appUrl = `${input.origin.replace(/\/+$/, "")}/app`;

  const roleLabel = isZh
    ? (input.role === "editor" ? "可编辑" : "可查看")
    : (input.role === "editor" ? "Can edit" : "Can view");
  const typeLabel = isZh
    ? (input.resourceType === "workspace" ? "工作空间" : "思维导图")
    : (input.resourceType === "workspace" ? "workspace" : "mind map");

  const subject = isZh
    ? `${safeInviter} 邀请你协作 Loomind ${typeLabel}「${safeName}」`
    : `${safeInviter} invited you to the "${safeName}" ${typeLabel} on Loomind`;

  const html = isZh
    ? `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#111827;line-height:1.6;">
  <p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#6b7280;margin:0 0 8px;">LOOMIND COLLABORATION</p>
  <h1 style="font-size:20px;font-weight:600;margin:0 0 14px;">你收到了一份协作邀请</h1>
  <p style="margin:0 0 16px;"><strong>${escapeHtml(safeInviter)}</strong> 邀请你以 <strong>${escapeHtml(roleLabel)}</strong> 身份加入${escapeHtml(typeLabel)}「<strong>${escapeHtml(safeName)}</strong>」。</p>
  <p style="margin:0 0 22px;"><a href="${escapeHtml(appUrl)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:500;">打开 Loomind 接受邀请</a></p>
  <p style="font-size:12px;color:#6b7280;margin:0;">请使用受邀邮箱（${escapeHtml(input.toEmail)}）登录 Loomind，在工作区顶部收件箱中确认加入。该邀请 7 天内有效。</p>
</div>`
    : `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#111827;line-height:1.6;">
  <p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#6b7280;margin:0 0 8px;">LOOMIND COLLABORATION</p>
  <h1 style="font-size:20px;font-weight:600;margin:0 0 14px;">You've been invited to collaborate</h1>
  <p style="margin:0 0 16px;"><strong>${escapeHtml(safeInviter)}</strong> invited you (${escapeHtml(roleLabel)}) to the ${escapeHtml(typeLabel)} <strong>${escapeHtml(safeName)}</strong>.</p>
  <p style="margin:0 0 22px;"><a href="${escapeHtml(appUrl)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:500;">Open Loomind to accept</a></p>
  <p style="font-size:12px;color:#6b7280;margin:0;">Sign in to Loomind with ${escapeHtml(input.toEmail)} to accept the invitation from your workspace inbox. Valid for 7 days.</p>
</div>`;

  const text = isZh
    ? `${safeInviter} 邀请你以「${roleLabel}」身份加入 Loomind ${typeLabel}「${safeName}」。\n请使用 ${input.toEmail} 打开 ${appUrl} 登录并接受邀请（7 天内有效）。`
    : `${safeInviter} invited you (${roleLabel}) to the "${safeName}" ${typeLabel} on Loomind.\nOpen ${appUrl} and sign in as ${input.toEmail} to accept (valid for 7 days).`;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [input.toEmail],
        subject,
        html,
        text,
      }),
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) {
      console.warn(JSON.stringify({ event: "invite_email_delivery_failed", status: response.status }));
      return false;
    }
    return true;
  } catch {
    console.warn(JSON.stringify({ event: "invite_email_delivery_timeout" }));
    return false;
  }
}
