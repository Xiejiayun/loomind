import "./editor-styles.css";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { ArrowRight, CloudUpload, FileUp, LayoutGrid, RotateCcw, Sparkles } from "lucide-react";
import {
  getTemplate,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  type MindmapDocument,
} from "@mindmap/core";
import {
  AiClientError,
  MindmapEditor,
  type AiChatMessage,
  type EditorAiRuntime,
  type LeftPanelMode,
} from "@mindmap/editor";
import { lazyWithChunkRecovery } from "./chunk-recovery.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { mapTitle } from "./drafts/shared.js";
import { importMindmapFileWithWarnings, SUPPORTED_IMPORT_EXTENSIONS } from "./file-import.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { navigate } from "./navigation.js";
import { stageTryDocument } from "./try-handoff.js";
import { Brand, LanguageToggle, ThemeToggle, type UiTheme } from "./ui.js";

const TemplatePickerDialog = lazyWithChunkRecovery(() =>
  import("./TemplatePickerDialog.js").then(({ TemplatePickerDialog }) => ({ default: TemplatePickerDialog })),
);

export const SANDBOX_DRAFT_KEY = "loomind:sandbox-draft:v1";

function loadSandboxDraft(): MindmapDocument {
  try {
    const raw = localStorage.getItem(SANDBOX_DRAFT_KEY);
    if (raw) {
      const parsed = MindmapDocumentSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
      localStorage.removeItem(SANDBOX_DRAFT_KEY);
    }
  } catch {
    // Ignore storage read errors
  }
  return getTemplate("blank-organic").create();
}

function saveSandboxDraft(doc: MindmapDocument): void {
  try {
    localStorage.setItem(SANDBOX_DRAFT_KEY, JSON.stringify(doc));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearSandboxDraft(): void {
  try {
    localStorage.removeItem(SANDBOX_DRAFT_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function SandboxApp({
  theme,
  toggleTheme,
  signedIn,
}: {
  theme: UiTheme;
  toggleTheme: () => void;
  signedIn: boolean;
}) {
  const { t, locale } = useI18n();
  const s = t.sandbox;
  const [adapter] = useState(() => new LocalImmerSyncAdapter(loadSandboxDraft()));
  const [title, setTitle] = useState(() => mapTitle(adapter.getDocument()));
  const [leftPanel, setLeftPanel] = useState<LeftPanelMode>(() =>
    typeof window !== "undefined" && window.innerWidth < 900 ? "none" : "outline",
  );
  const [templateOpen, setTemplateOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState("");
  const [pendingImport, setPendingImport] = useState<{
    name: string;
    document: MindmapDocument;
    warnings: string[];
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatMessagesRef = useRef<AiChatMessage[]>([]);

  useEffect(() => {
    let timer: number | undefined;
    const unsub = adapter.subscribe(() => {
      const current = adapter.getDocument();
      setTitle(mapTitle(current));
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        saveSandboxDraft(adapter.getDocument());
      }, 240);
    });
    return () => {
      unsub();
      window.clearTimeout(timer);
    };
  }, [adapter]);

  const handleSaveToCloud = useCallback(() => {
    const doc = adapter.getDocument();
    saveSandboxDraft(doc);
    stageTryDocument(doc, chatMessagesRef.current);
    const dest = "/app?importTry=1";
    if (signedIn) {
      navigate(dest);
    } else {
      navigate(`/login?next=${encodeURIComponent(dest)}`);
    }
  }, [adapter, signedIn]);

  const sandboxAiRuntime = useMemo<EditorAiRuntime>(
    () => ({
      tier: "free",
      config: {
        tier: "free",
        available: false,
        requiresLogin: true,
        isMock: false,
        providerLabel: "Loomind Cloud",
        modelLabel: "Sign in required",
        dailyLimit: 0,
        remainingToday: 0,
      },
      loading: false,
      onUpgradeToPro: handleSaveToCloud,
      transport: {
        async *stream(): AsyncGenerator<never> {
          yield* [];
          throw new AiClientError(
            "AUTH_REQUIRED",
            getWebMessages(locale).sandbox.aiRequiresSignIn,
            401,
          );
        },
      },
    }),
    [handleSaveToCloud, locale],
  );

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || importing) return;
    setImporting(true);
    setNotice("");
    try {
      const imported = await importMindmapFileWithWarnings(file);
      if (imported.warnings.length > 0) {
        setPendingImport({ name: file.name, document: imported.document, warnings: imported.warnings });
      } else {
        adapter.replaceDocument(imported.document);
        saveSandboxDraft(imported.document);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t.home.createError);
    } finally {
      setImporting(false);
    }
  }

  function applyImportedDoc(doc: MindmapDocument) {
    adapter.replaceDocument(doc);
    saveSandboxDraft(doc);
    setPendingImport(null);
  }

  function handleReset() {
    const fresh = getTemplate("blank-organic").create();
    adapter.replaceDocument(fresh);
    saveSandboxDraft(fresh);
    setNotice("");
  }

  return (
    <div className="lm-editor-host lm-sandbox-host">
      {notice && (
        <div className="lm-editor-alerts">
          <div className="lm-editor-error" role="status">
            <span>{notice}</span>
            <button type="button" className="lm-text-button" onClick={() => setNotice("")}>
              {t.common.close}
            </button>
          </div>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        hidden
        accept={SUPPORTED_IMPORT_EXTENSIONS.join(",")}
        onChange={(e) => void handleFileChange(e)}
      />
      <MindmapEditor
        adapter={adapter}
        chromeTheme={theme}
        locale={locale}
        leftPanel={leftPanel}
        onLeftPanelChange={setLeftPanel}
        aiRuntime={sandboxAiRuntime}
        onAiMessagesChange={(msgs) => {
          chatMessagesRef.current = msgs;
        }}
        enableVideoPreview
        accountControl={
          <div className="lm-editor-navigation">
            <Brand to="/" compact />
            <span className="lm-editor-map-title" title={title}>
              {title}
            </span>
            <span className="lm-editor-viewer-label @max-[1000px]/navigation:hidden" title={s.localOnlyHint}>
              {s.badge}
            </span>
            <button
              type="button"
              className="lm-editor-nav-btn"
              onClick={() => setTemplateOpen(true)}
              title={t.home.templates}
            >
              <LayoutGrid size={13} aria-hidden="true" />
              <span className="@max-[1220px]/navigation:sr-only">{t.home.templates}</span>
            </button>
            <button
              type="button"
              className="lm-editor-nav-btn"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
              title={t.home.importFile}
            >
              <FileUp size={13} aria-hidden="true" />
              <span className="@max-[1220px]/navigation:sr-only">
                {importing ? t.home.importingFile : t.home.importFile}
              </span>
            </button>
            <button
              type="button"
              className="lm-editor-nav-btn"
              onClick={() => setResetConfirmOpen(true)}
              title={s.resetBtn}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span className="@max-[1220px]/navigation:sr-only">{s.resetBtn}</span>
            </button>
            <LanguageToggle />
            <ThemeToggle theme={theme} toggle={toggleTheme} />
            <button
              type="button"
              className="lm-primary-button lm-public-copy-btn"
              onClick={handleSaveToCloud}
              title={s.saveToCloudHint}
            >
              <CloudUpload className="@[720px]/navigation:hidden" size={16} aria-hidden="true" />
              <Sparkles className="@max-[720px]/navigation:hidden" size={13} aria-hidden="true" />
              <span className="@max-[720px]/navigation:sr-only">{signedIn ? s.importToWorkspaceBtn : s.saveToCloudBtn}</span>
              <ArrowRight className="@max-[720px]/navigation:hidden" size={13} aria-hidden="true" />
            </button>
          </div>
        }
      />

      {templateOpen && (
        <Suspense fallback={null}>
          <TemplatePickerDialog
            open={templateOpen}
            theme={theme}
            onClose={() => setTemplateOpen(false)}
            onSelect={async (doc) => {
              adapter.replaceDocument(doc);
              saveSandboxDraft(doc);
            }}
          />
        </Suspense>
      )}

      {pendingImport && (
        <ConfirmDialog
          open
          tone="primary"
          eyebrow={t.home.importFile}
          title={pendingImport.name}
          description={pendingImport.warnings.join(" ")}
          confirmLabel={t.home.importFile}
          busyLabel={t.home.importingFile}
          onConfirm={() => applyImportedDoc(pendingImport.document)}
          onClose={() => setPendingImport(null)}
        />
      )}

      <ConfirmDialog
        open={resetConfirmOpen}
        eyebrow={s.badge}
        title={s.resetTitle}
        description={s.resetConfirm}
        confirmLabel={s.resetBtn}
        busyLabel={s.resetBtn}
        onConfirm={() => {
          handleReset();
          setResetConfirmOpen(false);
        }}
        onClose={() => setResetConfirmOpen(false)}
      />
    </div>
  );
}
