import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ShieldCheck } from "lucide-react";
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { GoogleLogin, GoogleOAuthProvider } from "@react-oauth/google";
import { getLocaleMeta } from "@mindmap/core/i18n";
import { useI18n } from "../i18n.js";
import { authRequest } from "./session.js";
import { LOGIN_ACTION, type LoginChallenge, type Session } from "./shared.js";

export function LoginForm({ theme, onSessionChange, onSuccess }: {
  theme: "dark" | "light";
  onSessionChange: (session: Session) => void;
  onSuccess: () => void;
}) {
  const { locale, t } = useI18n();
  const widget = useRef<TurnstileInstance>(null);
  const attempt = useRef(0);
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  const [token, setToken] = useState("");
  const [needsInteraction, setNeedsInteraction] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const begin = useCallback(async () => {
    const current = ++attempt.current;
    setError("");
    setChallenge(null);
    setToken("");
    setNeedsInteraction(false);
    try {
      const next = await authRequest<LoginChallenge>("challenge");
      if (current === attempt.current) setChallenge(next);
    } catch (reason) {
      if (current === attempt.current) setError(reason instanceof Error ? reason.message : t.login.prepareError);
    }
  }, [t.login.prepareError]);

  // Kick off challenge + Turnstile + Google GSI preload on mount so humans get 1-click login.
  useEffect(() => {
    void begin();
    const cancelPending = () => { ++attempt.current; };
    return cancelPending;
  }, [begin]);

  async function submit(credential?: string) {
    if (busy) return;
    if (!credential || !token) {
      setError(t.login.reverifyError);
      setNeedsInteraction(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const session = await authRequest<Session>("google", "POST", { credential, turnstileToken: token });
      onSessionChange(session);
      onSuccess();
    } catch (reason) {
      widget.current?.reset();
      setToken("");
      setChallenge(null);
      setError(reason instanceof Error ? reason.message : t.login.loginFailed);
    } finally {
      setBusy(false);
    }
  }

  const readyForGoogle = Boolean(challenge && token);

  return (
    <div className="lm-login-form">
      <div className="lm-login-panel">
        <div className="lm-login-panel-head">
          {readyForGoogle ? (
            <span className="lm-login-verified-pill">
              <CheckCircle2 size={13} aria-hidden="true" /> {t.login.verifiedPill}
            </span>
          ) : (
            <span className="lm-login-panel-title">
              <ShieldCheck size={14} aria-hidden="true" /> {t.login.verifyTitle}
            </span>
          )}
        </div>

        <p className="lm-login-panel-desc">
          {readyForGoogle ? t.login.googleDesc : t.login.verifyDesc}
        </p>

        {challenge ? (
          <>
            <div className={`lm-turnstile-box${readyForGoogle && !needsInteraction ? " is-verified" : ""}`}>
              <Turnstile
                key={challenge.nonce}
                ref={widget}
                siteKey={challenge.turnstileSiteKey}
                options={{
                  action: LOGIN_ACTION,
                  appearance: "interaction-only",
                  size: "flexible",
                  theme,
                  language: getLocaleMeta(locale).turnstileLang,
                }}
                onBeforeInteractive={() => setNeedsInteraction(true)}
                onAfterInteractive={() => setNeedsInteraction(false)}
                onSuccess={(value) => {
                  setToken(value);
                  setNeedsInteraction(false);
                  setError("");
                }}
                onExpire={() => {
                  setToken("");
                  setNeedsInteraction(false);
                }}
                onTimeout={() => {
                  setToken("");
                  setError(t.login.turnstileTimeout);
                }}
                onError={() => {
                  setToken("");
                  setError(t.login.turnstileError);
                }}
                scriptOptions={{ onError: () => setError(t.login.turnstileScriptError) }}
              />
            </div>

            <GoogleOAuthProvider
              clientId={challenge.googleClientId}
              locale={getLocaleMeta(locale).googleLocale}
              onScriptLoadError={() => setError(t.login.googleScriptError)}
            >
              <div className={`lm-google-wrap${readyForGoogle ? "" : " is-preparing"}`}>
                {busy ? (
                  <span className="lm-muted">{t.login.signingIn}</span>
                ) : readyForGoogle ? (
                  <GoogleLogin
                    nonce={challenge.nonce}
                    useOneTap
                    text="continue_with"
                    theme={theme === "dark" ? "filled_black" : "outline"}
                    width="320"
                    onSuccess={({ credential }) => void submit(credential)}
                    onError={() => setError(t.login.googleError)}
                  />
                ) : (
                  <span className="lm-muted" aria-live="polite">{t.login.preparingVerify}</span>
                )}
              </div>
            </GoogleOAuthProvider>
          </>
        ) : (
          <div className="lm-turnstile-box">
            <span className="lm-muted" aria-live="polite">{error || t.login.preparingVerify}</span>
          </div>
        )}
      </div>

      {error && (
        <div className="lm-form-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void begin()}
            disabled={busy}
          >
            {t.common.retry}
          </button>
        </div>
      )}
    </div>
  );
}
