import { ArrowLeft, ArrowRight } from "lucide-react";
import { useI18n } from "./i18n.js";
import { AppLink } from "./navigation.js";
import { Brand, LanguageToggle, ThemeToggle, type UiTheme } from "./ui.js";

export type LegalDocKind = "terms" | "privacy";

const LEGAL_UPDATED_DATE = "2026-12-17";

interface LegalSection {
  heading: string;
  body: string;
}

function buildLegalContent(kind: LegalDocKind, isZh: boolean): {
  eyebrow: string;
  updatedLabel: string;
  sections: LegalSection[];
} {
  if (kind === "terms") {
    return isZh
      ? {
          eyebrow: "TERMS OF SERVICE",
          updatedLabel: `生效与最近更新日期：${LEGAL_UPDATED_DATE}`,
          sections: [
            {
              heading: "1. 服务范围与账户资格",
              body: "Loomind 提供云端思维导图画布、实时协作、基于来源片段的 AI 辅助生成、演示故事板（Director Pitch）以及 MCP / Agent API 接口。您需要通过有效的邮箱身份登录并对名下账户及个人 API 密钥（PAT）的安全性负责。",
            },
            {
              heading: "2. 知识产权与用户内容归属",
              body: "您在 Loomind 创建、导入或上传的所有思维导图、资料文档、评论及导出成果的完整知识产权均归您或您的组织所有。Loomind 软件、渲染引擎与品牌资产受商业专有许可与著作权法保护，仅在为您提供本服务所需的最小范围内处理您的数据。",
            },
            {
              heading: "3. AI 辅助生成与事实核验",
              body: "AI 生成的结构、摘要与建议仅供辅助思考与决策参考，可能包含不完整或不准确的信息。对于关键商业、法律、财务或医疗决策，请结合节点引文（Provenance）核对原始资料。",
            },
            {
              heading: "4. 订阅、配额与自助取消",
              body: "核心导图编辑与无水印矢量/位图导出永久免费提供。付费方案（Pro / Team）按周期通过 Stripe 结算并自动续订；您可随时在「工作区 → 方案与用量 → 管理订阅账单」中自助变更或取消续订，或在账户设置中彻底注销账户。",
            },
            {
              heading: "5. 合理使用与服务保障",
              body: "请勿利用本服务传播违法侵权内容、绕过速率或安全限制、或对基础设施发起滥用请求。我们致力于提供高可用与多副本持久化保障，并在法律允许的最大范围内以当前可用状态提供服务。",
            },
          ],
        }
      : {
          eyebrow: "TERMS OF SERVICE",
          updatedLabel: `Effective & Last Updated: ${LEGAL_UPDATED_DATE}`,
          sections: [
            {
              heading: "1. Service Scope & Account Eligibility",
              body: "Loomind provides a spatial mind-mapping workspace, live CRDT collaboration, source-grounded AI synthesis, Director Pitch storyboards, and MCP / Agent API endpoints. You are responsible for maintaining the security of your authenticated account and any Personal API Tokens (PATs) you issue.",
            },
            {
              heading: "2. Ownership & Intellectual Property",
              body: "You retain 100% ownership and intellectual property rights over all mind maps, imported documents, notes, reviews, and exported deliverables you create on Loomind. Loomind's software, layout engine, and brand assets remain protected under proprietary commercial licensing, and we process your content solely to deliver the features you invoke.",
            },
            {
              heading: "3. AI Synthesis & Human Verification",
              body: "AI-generated branches, critiques, and summaries are designed to accelerate structured thinking and may occasionally contain inaccuracies. Always verify material business, legal, financial, or medical conclusions against attached source citations.",
            },
            {
              heading: "4. Plans, Quotas & Self-Serve Cancellation",
              body: "Core mind mapping, mixed layouts, and watermark-free PDF/SVG/PNG/Markdown/XMind exports are available on the Free tier. Paid subscriptions (Pro / Team) are billed via Stripe and renew automatically until canceled; you may manage or cancel your subscription anytime from Plan & Usage → Manage Billing, or permanently delete your account in Account Settings.",
            },
            {
              heading: "5. Acceptable Use & Service Availability",
              body: "You agree not to misuse Loomind to distribute unlawful content, bypass rate limits or security boundaries, or disrupt multi-tenant infrastructure. Loomind is provided on an 'as available' basis to the maximum extent permitted by applicable law.",
            },
          ],
        };
  }

  return isZh
    ? {
        eyebrow: "PRIVACY POLICY",
        updatedLabel: `生效与最近更新日期：${LEGAL_UPDATED_DATE}`,
        sections: [
          {
            heading: "1. 我们收集与最小化处理的数据",
            body: "我们仅收集提供服务所必需的最少信息：（a）Google 登录验证后的唯一账户标识与邮箱；（b）您主动创建并同步到云端的思维导图、历史版本、协作评论与工作空间关系；（c）用于安全审计与防滥用的无隐私遥测指标（不含导图正文、提示词或邀请令牌）。",
          },
          {
            heading: "2. 本地优先与决策资料隐私边界",
            body: "在 `/sandbox` 本地沙盒中编辑的内容仅保存在您的浏览器本地存储中，零上传云端。在命名资料（Named Sources）工作流中，PDF/Office/字幕文件首先在您的浏览器本机解析；仅您勾选纳入预算的片段会在发起 AI 请求时传输至模型接口，绝不用于训练第三方公共基础模型。",
          },
          {
            heading: "3. 存储安全与基础设施",
            body: "云端数据加密存储于 Cloudflare D1 与 R2 基础设施，会话凭证采用 `__Host-` 严格同源 HttpOnly 安全 Cookie，所有个人 API 密钥与公开分享密码均仅以单向加密哈希（SHA-256 / PBKDF2）存储。",
          },
          {
            heading: "4. 数据导出、退订与账号彻底删除权（GDPR / CCPA）",
            body: "您随时可以将导图无锁定导出为 JSON 完整备份、Markdown、OPML、XMind、SVG、PDF 或 PNG。您可在「账户设置 → 注销账户」中一键永久删除账户——系统将立即清除您名下所有云端导图、历史快照、内容块、工作空间、API 密钥、订阅关联及本机缓存。",
          },
        ],
      }
    : {
        eyebrow: "PRIVACY POLICY",
        updatedLabel: `Effective & Last Updated: ${LEGAL_UPDATED_DATE}`,
        sections: [
          {
            heading: "1. Data Minimization & What We Collect",
            body: "We collect only the minimum data required to operate Loomind: (a) your verified account identifier and email address upon sign-in; (b) mind maps, revisions, review threads, and workspace memberships you choose to sync to the cloud; and (c) zero-PII operational metrics (never containing prompts, document text, or share tokens).",
          },
          {
            heading: "2. Local-First Sandbox & Grounded Source Privacy",
            body: "Drafts created in `/sandbox` stay strictly in your browser storage with zero cloud calls unless you explicitly choose to sign in and import them. When using Named Sources (PDF, Office, transcripts), files are parsed locally in your browser; only the specific passages you select are sent for synthesis, and your content is never used to train third-party foundation models.",
          },
          {
            heading: "3. Encryption & Infrastructure Security",
            body: "Cloud documents and content-addressed blobs are stored on Cloudflare D1 and R2 with strict tenant isolation. Sessions use `__Host-` SameSite=Strict HttpOnly cookies, and API tokens and share passwords are stored exclusively as cryptographic hashes (SHA-256 / PBKDF2).",
          },
          {
            heading: "4. Portability & Right to Erasure (GDPR / CCPA)",
            body: "You can export your work at any time in open, lock-in-free formats (Loomind JSON, Markdown, OPML, XMind, SVG, PDF, PNG). You can permanently erase your account and all owned maps, revisions, blobs, workspaces, API tokens, entitlements, and local caches at any time from Account Settings → Delete Account.",
          },
        ],
      };
}

export function LegalPage({
  kind,
  signedIn,
  theme,
  toggle,
}: {
  kind: LegalDocKind;
  signedIn: boolean;
  theme: UiTheme;
  toggle: () => void;
}) {
  const { locale, t } = useI18n();
  const isZh = locale === "zh" || locale === "zh-TW";
  const content = buildLegalContent(kind, isZh);
  const title = kind === "terms" ? t.legal.termsTitle : t.legal.privacyTitle;
  const otherHref = kind === "terms" ? "/privacy" : "/terms";
  const otherLabel = kind === "terms" ? t.legal.privacyLink : t.legal.termsLink;

  return (
    <div className="lm-public">
      <div className="lm-public-atmosphere" aria-hidden="true">
        <div className="lm-ambient-glow" />
        <div className="lm-public-dotgrid" />
      </div>
      <header className="lm-site-header">
        <div className="lm-header-wide lm-site-header-inner">
          <Brand to={signedIn ? "/app" : "/"} />
          <nav aria-label={t.landing.navAria}>
            <AppLink href={signedIn ? "/app" : "/"} className="lm-secondary-button">
              <ArrowLeft size={13} /> {signedIn ? t.notFound.backToWorkspace : t.login.backHome}
            </AppLink>
            <LanguageToggle />
            <ThemeToggle theme={theme} toggle={toggle} />
          </nav>
        </div>
      </header>

      <main className="lm-public-main lm-container" style={{ maxWidth: 760, paddingTop: 56, paddingBottom: 72 }}>
        <span className="lm-eyebrow">{content.eyebrow}</span>
        <h1 style={{ fontSize: "clamp(1.75rem, 3vw, 2.35rem)", marginTop: 8, marginBottom: 8 }}>{title}</h1>
        <p className="lm-muted" style={{ fontSize: 13, marginBottom: 32 }}>{content.updatedLabel}</p>

        <div style={{ display: "grid", gap: 24 }}>
          {content.sections.map((sec) => (
            <section
              key={sec.heading}
              style={{
                padding: "20px 22px",
                borderRadius: 14,
                border: "1px solid var(--lm-border-subtle)",
                background: "var(--lm-bg-elevated)",
              }}
            >
              <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>{sec.heading}</h2>
              <p style={{ fontSize: 14, lineHeight: 1.7, margin: 0, opacity: 0.88 }}>{sec.body}</p>
            </section>
          ))}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 36, paddingTop: 20, borderTop: "1px solid var(--lm-border-subtle)" }}>
          <AppLink href={otherHref} className="lm-secondary-button">
            {otherLabel} <ArrowRight size={13} />
          </AppLink>
          <AppLink href={signedIn ? "/app" : "/sandbox"} className="lm-primary-button">
            {signedIn ? t.landing.workspaceCta : t.landing.sandboxCta} <ArrowRight size={13} />
          </AppLink>
        </div>
      </main>
    </div>
  );
}
