import { Component, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowDown, ArrowRight, Boxes, GitBranch, Sparkles } from "lucide-react";
import { useSession } from "./auth/session.js";
import type { Session } from "./auth/shared.js";
import { getLocaleMeta } from "@mindmap/core/i18n";
import { acceptInvite, previewInvite, type InvitePreview } from "./api.js";
import { attemptChunkReload, isStaleChunkError, lazyWithChunkRecovery } from "./chunk-recovery.js";
import { MAP_ID } from "./drafts/shared.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { AppLink, navigate, useRoute } from "./navigation.js";
import { Brand, LanguageToggle, LoomindMark, ThemeToggle, type ThemePreference, type UiTheme } from "./ui.js";
import { PERSONAL, spacePath } from "./workspace-groups.js";

const themeKey = "loomind-ui-theme";
const loadWorkspaceApp = () => import("./WorkspaceApp.js");
const LoginForm = lazyWithChunkRecovery(() => import("./auth/LoginForm.js").then(({ LoginForm }) => ({ default: LoginForm })));
const WorkspaceApp = lazyWithChunkRecovery(() => loadWorkspaceApp().then(({ WorkspaceApp }) => ({ default: WorkspaceApp })));
const PublicViewer = lazyWithChunkRecovery(() => import("./ReadOnlyMap.js").then(({ ReadOnlyMap }) => ({ default: ReadOnlyMap })));
const SandboxApp = lazyWithChunkRecovery(() => import("./SandboxApp.js").then(({ SandboxApp }) => ({ default: SandboxApp })));
const LegalPage = lazyWithChunkRecovery(() => import("./LegalPage.js").then(({ LegalPage }) => ({ default: LegalPage })));
type LandingShowcaseModule = typeof import("./LandingShowcase.js");
let cachedShowcaseModule: LandingShowcaseModule | null = null;
const loadLandingShowcase = () => import("./LandingShowcase.js");

// Kick off route chunk + streaming Loro WASM downloads in parallel with /api/auth/session.
if (typeof window !== "undefined") {
  const path = window.location.pathname;
  if (path === "/") {
    void loadLandingShowcase().then((mod) => { cachedShowcaseModule = mod; }).catch(() => {});
  } else if (path.startsWith("/app")) {
    void loadWorkspaceApp().catch(() => {});
    if (path.startsWith("/app/mindmaps/")) {
      void import("./EditorWorkspace.js").catch(() => {});
      void import("@mindmap/core/loro").catch(() => {});
    }
  }
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    if (isStaleChunkError(error)) {
      attemptChunkReload();
    }
  }

  render() {
    if (this.state.hasError) {
      const copy = getWebMessages().errorBoundary;
      return (
        <div className="lm-theme lm-not-found" role="alert">
          <span className="lm-eyebrow">{copy.eyebrow}</span>
          <h1>{copy.title}</h1>
          <p className="lm-muted">{copy.desc}</p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 12 }}>
            <button type="button" className="lm-primary-button" onClick={() => window.location.reload()}>
              {copy.reload}
            </button>
            <button
              type="button"
              className="lm-secondary-button"
              onClick={() => {
                this.setState({ hasError: false });
                navigate("/app", true);
              }}
            >
              {copy.backToWorkspace}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const systemThemeQuery = "(prefers-color-scheme: dark)";

function subscribeSystemTheme(notify: () => void) {
  const media = window.matchMedia(systemThemeQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    try {
      const saved = localStorage.getItem(themeKey);
      return saved === "system" || saved === "light" ? saved : "dark";
    } catch { return "dark"; }
  });
  const theme = useSyncExternalStore(subscribeSystemTheme, (): UiTheme => {
    if (preference !== "system") return preference;
    return window.matchMedia(systemThemeQuery).matches ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.uiTheme = theme;
    try { localStorage.setItem(themeKey, preference); } catch { /* The preference is optional. */ }
  }, [theme, preference]);
  return { theme, preference, setPreference, toggle: () => setPreference(theme === "dark" ? "light" : "dark") };
}

function safeNext(search: string) {
  const next = new URLSearchParams(search).get("next");
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/app";
  try {
    const resolved = new URL(next, window.location.origin);
    if (resolved.origin !== window.location.origin) return "/app";
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return "/app";
  }
}

function loginNextTarget(search: string, hash: string) {
  const nextPath = safeNext(search);
  return nextPath === "/invite" && hash ? `/invite${hash}` : nextPath;
}

export function App() {
  const route = useRoute();
  const appearance = useTheme();
  const { theme } = appearance;
  const { t, locale } = useI18n();

  useEffect(() => {
    document.documentElement.lang = getLocaleMeta(locale).htmlLang;
  }, [locale]);

  useEffect(() => {
    document.title = "Loomind";
  }, []);

  if (route.pathname.startsWith("/view/")) return <AppErrorBoundary><div className="lm-theme lm-public-map" data-theme={theme}>
    <Suspense fallback={<div className="lm-loading">{t.editorWorkspace.loadingShared}</div>}>
      <PublicViewer key={route.pathname + route.hash} id={route.pathname.slice(6)} access={{ token: route.hash.slice(1) }} theme={theme}/>
    </Suspense>
  </div></AppErrorBoundary>;
  return <AppErrorBoundary><SessionRoutes route={route} {...appearance}/></AppErrorBoundary>;
}

function SessionRoutes({ route, theme, toggle, preference, setPreference }: { route: ReturnType<typeof useRoute> } & ReturnType<typeof useTheme>) {
  const { session, changeSession, sessionError, refresh } = useSession();
  const { t } = useI18n();
  const isLegacyTry = route.pathname === "/try" || route.pathname === "/try/";
  useEffect(() => {
    if (isLegacyTry) {
      navigate("/app", true);
      return;
    }
    if (!session) return;
    const legacySpace = route.pathname === "/app" || route.pathname === "/app/library" ? new URLSearchParams(route.search).get("workspace") : null;
    const isLegacyCreate = route.pathname === "/app/create" || route.pathname.startsWith("/app/create/");
    if (session.user && route.pathname === "/") navigate("/app", true);
    else if (session.user && route.pathname === "/login") navigate(loginNextTarget(route.search, route.hash), true);
    else if (session.user && isLegacyCreate) navigate("/app", true);
    else if (session.user && legacySpace && MAP_ID.test(legacySpace)) navigate(spacePath(legacySpace), true);
    else if (session.user && route.pathname === "/app/library") navigate(spacePath(PERSONAL), true);
    else if (!session.user && route.pathname.startsWith("/app")) navigate(`/login?next=${encodeURIComponent(route.pathname + route.search)}`, true);
  }, [isLegacyTry, session, route.pathname, route.search, route.hash]);

  const notice = sessionError && <div className="lm-session-notice" role="alert">{sessionError} <button type="button" onClick={() => void refresh()}>{t.common.retry}</button></div>;
  if (isLegacyTry) return <div className="lm-theme lm-loading" data-theme={theme}>{t.common.loadingApp}</div>;
  if (route.pathname === "/sandbox" || route.pathname === "/sandbox/") {
    return (
      <div className="lm-theme lm-public-map" data-theme={theme}>
        {notice}
        <Suspense fallback={<div className="lm-loading">{t.common.loadingApp}</div>}>
          <SandboxApp theme={theme} toggleTheme={toggle} signedIn={Boolean(session?.user)} />
        </Suspense>
      </div>
    );
  }
  if (route.pathname === "/terms" || route.pathname === "/privacy") {
    return (
      <div className="lm-theme" data-theme={theme}>
        {notice}
        <Suspense fallback={<div className="lm-loading">{t.common.loadingApp}</div>}>
          <LegalPage
            kind={route.pathname === "/terms" ? "terms" : "privacy"}
            signedIn={Boolean(session?.user)}
            theme={theme}
            toggle={toggle}
          />
        </Suspense>
      </div>
    );
  }
  if (route.pathname === "/" && !session?.user) return <div className="lm-theme" data-theme={theme}>{notice}<Landing theme={theme} toggle={toggle}/></div>;
  if (!session) return <div className="lm-theme lm-loading" data-theme={theme}>{t.common.loadingApp}</div>;
  if (route.pathname === "/invite" || route.pathname.startsWith("/invite/")) {
    const legacyToken = route.pathname.startsWith("/invite/") ? route.pathname.slice("/invite/".length) : "";
    const token = legacyToken || route.hash.slice(1);
    return <div className="lm-theme" data-theme={theme}>
      {notice}<InvitePage key={`${session.user?.id ?? ""}:${token}`} token={token} scrubLegacyPath={Boolean(legacyToken)} session={session} theme={theme} toggle={toggle}/>
    </div>;
  }
  if (session.user) {
    if (route.pathname === "/" || route.pathname === "/login" || route.pathname === "/app/create" || route.pathname.startsWith("/app/create/")) {
      return <div className="lm-theme lm-loading" data-theme={theme}>{t.common.enteringWorkspace}</div>;
    }
    if (route.pathname.startsWith("/app")) return <div className="lm-theme" data-theme={theme}>
      {notice}<Suspense fallback={<div className="lm-loading">{t.common.openingWorkspace}</div>}>
        <WorkspaceApp key={session.user.id} route={route} session={session} changeSession={changeSession}
          theme={theme} toggleTheme={toggle} themePreference={preference} onThemeChange={setPreference}/>
      </Suspense>
    </div>;
    return <div className="lm-theme" data-theme={theme}><NotFound to="/app" /></div>;
  }
  if (route.pathname.startsWith("/app")) return <div className="lm-theme lm-loading" data-theme={theme}>{t.common.openingLogin}</div>;
  if (route.pathname === "/login") {
    const nextTarget = loginNextTarget(route.search, route.hash);
    return <div className="lm-theme" data-theme={theme}>
      {notice}<LoginPage theme={theme} toggle={toggle} next={nextTarget} changeSession={changeSession}/>
    </div>;
  }
  return <div className="lm-theme" data-theme={theme}><NotFound to="/" /></div>;
}

function PublicAtmosphere() {
  return (
    <div className="lm-public-atmosphere" aria-hidden="true">
      <div className="lm-ambient-glow" />
      <div className="lm-public-dotgrid" />
    </div>
  );
}

function Landing({ theme, toggle }: { theme: UiTheme; toggle: () => void }) {
  const { t, locale } = useI18n();
  const [showcaseMod, setShowcaseMod] = useState<LandingShowcaseModule | null>(cachedShowcaseModule);
  useEffect(() => {
    if (showcaseMod) return;
    let active = true;
    void loadLandingShowcase().then((mod) => {
      cachedShowcaseModule = mod;
      if (active) setShowcaseMod(mod);
    }).catch(() => {});
    return () => { active = false; };
  }, [showcaseMod]);
  const featureIcons = [Sparkles, GitBranch, Boxes];
  const Showcase = showcaseMod?.LandingShowcase;
  const FeatureVisual = showcaseMod?.FeatureCardVisual;
  return <div className="lm-public">
    <PublicAtmosphere />
    <header className="lm-site-header">
      <div className="lm-header-wide lm-site-header-inner">
        <Brand to="/"/>
        <nav aria-label={t.landing.navAria}>
          <AppLink href="/app" className="lm-primary-button lm-header-cta">{t.landing.workspaceCta} <ArrowRight size={13}/></AppLink>
          <LanguageToggle/>
          <ThemeToggle theme={theme} toggle={toggle}/>
        </nav>
      </div>
    </header>
    <main className="lm-public-main">
      <section className="lm-hero lm-container">
        <div className="lm-hero-pill"><span className="lm-live-dot"/>{t.landing.heroPill}</div>
        <h1>{t.landing.heroTitleLine1}{getLocaleMeta(locale).cjkScript ? "" : " "}<span>{t.landing.heroTitleLine2}</span></h1>
        <p className="lm-hero-subtitle">{t.landing.heroSubtitle}</p>
        <div className="lm-hero-actions">
          <AppLink href="/app" className="lm-primary-button">{t.landing.workspaceCta} <ArrowRight size={14}/></AppLink>
          <AppLink href="/sandbox" className="lm-secondary-button">{t.landing.sandboxCta}</AppLink>
          <a href="#features" className="lm-secondary-button">{t.landing.heroSecondaryCta} <ArrowDown size={14}/></a>
        </div>
      </section>

      {Showcase ? (
        <Showcase />
      ) : (
        <div className="lm-showcase lm-preview-wide lm-showcase-placeholder" aria-hidden="true" />
      )}

      <section id="features" className="lm-features lm-container">
        <div className="lm-section-heading">
          <span className="lm-eyebrow">{t.landing.featuresEyebrow}</span>
          <h2>{t.landing.featuresTitleLine1}<br/>{t.landing.featuresTitleLine2}</h2>
        </div>
        <div className="lm-feature-grid">
          {t.landing.features.map((feat, idx) => {
            const Icon = featureIcons[idx] ?? Sparkles;
            return (
              <article key={feat.num}>
                <div className="lm-feature-card-head">
                  <span className="lm-feature-number">{feat.num}</span>
                  <Icon size={15}/>
                </div>
                {FeatureVisual ? (
                  <FeatureVisual index={idx} />
                ) : (
                  <div className="lm-feat-visual lm-feat-visual-placeholder" aria-hidden="true" />
                )}
                <h3>{feat.title}</h3>
                <p>{feat.desc}</p>
              </article>
            );
          })}
        </div>
      </section>

      <section className="lm-closing lm-container">
        <div>
          <h2>{t.landing.closingTitle}</h2>
          <p className="lm-closing-sub">{t.landing.closingSub}</p>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <AppLink href="/sandbox" className="lm-secondary-button">{t.landing.sandboxCta}</AppLink>
          <AppLink href="/app" className="lm-primary-button">{t.landing.workspaceCta} <ArrowRight size={15}/></AppLink>
        </div>
      </section>
      <footer className="lm-container" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "24px 0 40px", fontSize: 12, opacity: 0.72, borderTop: "1px solid var(--lm-border-subtle)" }}>
        <span>© {new Date().getFullYear()} Loomind</span>
        <div style={{ display: "flex", gap: 16 }}>
          <AppLink href="/sandbox">{t.landing.sandboxCta}</AppLink>
          <AppLink href="/terms">{t.legal.termsLink}</AppLink>
          <AppLink href="/privacy">{t.legal.privacyLink}</AppLink>
        </div>
      </footer>
    </main>
  </div>;
}

function LoginPage({ theme, toggle, next, changeSession }: { theme: UiTheme; toggle: () => void; next: string; changeSession: (session: Session) => void }) {
  const { t } = useI18n();
  return <div className="lm-public lm-login-page">
    <PublicAtmosphere />
    <header className="lm-site-header">
      <div className="lm-header-wide lm-site-header-inner">
        <Brand to="/"/>
        <div className="lm-header-actions"><AppLink href="/">{t.login.backHome}</AppLink><LanguageToggle/><ThemeToggle theme={theme} toggle={toggle}/></div>
      </div>
    </header>
    <main className="lm-login-main lm-public-main"><div className="lm-login-card"><div className="lm-login-symbol"><LoomindMark size={38}/></div>
      <p className="lm-eyebrow">LOOMIND</p><h1>{t.login.title}</h1><p className="lm-login-intro">{t.login.intro}</p>
      <Suspense fallback={<p className="lm-muted">{t.common.loadingApp}</p>}>
        <LoginForm theme={theme} onSessionChange={changeSession} onSuccess={() => navigate(next, true)}/>
      </Suspense>
      <div style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--lm-border-subtle)", display: "grid", gap: 8, fontSize: 12, textAlign: "center" }}>
        <AppLink href="/sandbox" className="lm-text-button" style={{ justifyContent: "center" }}>
          {t.landing.sandboxCta} <ArrowRight size={12}/>
        </AppLink>
        <p className="lm-muted" style={{ margin: 0, fontSize: 11 }}>
          {t.legal.loginAgreementPrefix}{" "}
          <AppLink href="/terms" style={{ textDecoration: "underline" }}>{t.legal.termsLink}</AppLink>
          {" · "}
          <AppLink href="/privacy" style={{ textDecoration: "underline" }}>{t.legal.privacyLink}</AppLink>
        </p>
      </div>
    </div></main>
  </div>;
}

function InvitePage({ token, scrubLegacyPath, session, theme, toggle }: { token: string; scrubLegacyPath?: boolean; session: Session; theme: UiTheme; toggle: () => void }) {
  const { t } = useI18n();
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (scrubLegacyPath && token) history.replaceState(null, "", `/invite#${token}`);
  }, [scrubLegacyPath, token]);
  useEffect(() => {
    let active = true;
    void previewInvite(token).then((value) => { if (active) setInvite(value); }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : t.invite.unavailable);
    });
    return () => { active = false; };
  }, [token, t.invite.unavailable]);
  async function accept() {
    setBusy(true);
    setError("");
    try {
      const result = await acceptInvite(token);
      if (!mounted.current) return;
      navigate(result.type === "mindmap" ? `/app/mindmaps/${result.id}` : spacePath(result.id), true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : t.invite.joinFailed); }
    finally { setBusy(false); }
  }
  return <div className="lm-public lm-login-page">
    <PublicAtmosphere />
    <header className="lm-site-header">
      <div className="lm-header-wide lm-site-header-inner">
        <Brand to={session.user ? "/app" : "/"}/>
        <div className="lm-header-actions"><LanguageToggle/><ThemeToggle theme={theme} toggle={toggle}/></div>
      </div>
    </header>
    <main className="lm-login-main lm-public-main"><div className="lm-login-card lm-invite-card"><div className="lm-login-symbol"><Boxes size={22}/></div><p className="lm-eyebrow">{t.invite.eyebrow}</p>
      <h1>{invite ? (invite.type === "workspace" ? t.invite.joinWorkspace : t.invite.joinMap) : t.invite.defaultTitle}</h1>
      {invite && <div className="lm-invite-detail"><strong>{invite.name}</strong><span>{invite.role === "editor" ? t.common.canEdit : t.common.canView} · {t.invite.validSevenDays}</span></div>}
      {error && <p className="lm-form-error" role="alert">{error}</p>}
      {!invite && !error && <p className="lm-muted">{t.invite.loading}</p>}
      {invite && (session.user ? <button type="button" className="lm-primary-button" disabled={busy} onClick={() => void accept()}>{busy ? t.invite.joining : t.invite.accept}<ArrowRight size={16}/></button>
        : <AppLink href={`/login?next=${encodeURIComponent("/invite")}#${token}`} className="lm-primary-button">{t.invite.loginToJoin} <ArrowRight size={16}/></AppLink>)}
    </div></main>
  </div>;
}

function NotFound({ to }: { to: string }) {
  const { t } = useI18n();
  return <div className="lm-not-found"><span className="lm-eyebrow">{t.notFound.eyebrow}</span><h1>{t.notFound.pageTitle}</h1><AppLink href={to} className="lm-primary-button">{t.notFound.backToLoomind} <ArrowRight size={16}/></AppLink></div>;
}
