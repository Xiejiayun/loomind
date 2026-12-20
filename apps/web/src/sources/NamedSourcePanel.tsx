import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useI18n } from "../i18n.js";
import {
  appendNamedSourceFile,
  createNamedSource,
  MAX_NAMED_SOURCES,
  MAX_SOURCE_CHARS,
  parseNamedSourceFile,
  selectBalancedPassages,
  selectRelevantPassages,
  sourcePassages,
  updateNamedSourceText,
  updateNamedSourceVideoUrl,
  type NamedSourceDraft,
} from "./preflight.js";

export function NamedSourcePanel({ drafts, onChange, onPendingChange, mode, onModeChange, query = "", disabled = false }: {
  drafts: NamedSourceDraft[]; onChange: Dispatch<SetStateAction<NamedSourceDraft[]>>;
  onPendingChange: (count: number) => void;
  mode: "sources_only" | "sources_plus_web"; onModeChange: (mode: "sources_only" | "sources_plus_web") => void;
  query?: string;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(0);
  const full = drafts.length + pending >= MAX_NAMED_SOURCES;
  useLayoutEffect(() => {
    onPendingChange(pending);
    return () => onPendingChange(0);
  }, [pending, onPendingChange]);
  const count = drafts.reduce((total, draft) => total + draft.selected.length, 0);
  const update = (id: string, patch: Partial<NamedSourceDraft>) => onChange((items) => items.map((item) => item.sourceId === id ? { ...item, ...patch } : item));

  async function handleFileUpload(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file || full || disabled) return;
    setUploadError("");
    setPending((count) => count + 1);
    try {
      const created = await parseNamedSourceFile(file, []);
      if (!input.isConnected) return;
      onChange((items) => appendNamedSourceFile(items, created, query));
      setExpanded(created.sourceId);
    } catch (reason) {
      if (input.isConnected) setUploadError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (input.isConnected) setPending((count) => count - 1);
    }
  }

  return <fieldset className="lm-source-panel" disabled={disabled}>
    <legend>{t.sources.title}</legend>
    {drafts.length > 0 && <>
      <p className="lm-source-help">{t.sources.privacy}</p>
      <label className="lm-source-mode"><span>{t.sources.title}</span><select value={mode}
        onChange={(event) => onModeChange(event.target.value as typeof mode)}>
        <option value="sources_only">{t.sources.only}</option>
        <option value="sources_plus_web">{t.sources.withWeb}</option>
      </select></label>
    </>}
    {drafts.map((draft) => {
      const passages = sourcePassages(draft);
      const isBinaryDoc =
        draft.sourceFormat === "pdf" ||
        draft.sourceFormat === "docx" ||
        draft.sourceFormat === "pptx" ||
        draft.sourceFormat === "xlsx";
      return <section className="lm-source-card" key={draft.sourceId}>
        <div className="lm-source-card-heading">
          <label><span className="lm-sr-only">{t.sources.name}</span>
            <input aria-label={t.sources.name} maxLength={120} value={draft.name} placeholder={t.sources.name}
              onChange={(event) => update(draft.sourceId, { name: event.target.value })}/></label>
          {draft.sourceFormat && draft.sourceFormat !== "text" && (
            <span className="lm-source-format-badge">{draft.sourceFormat.toUpperCase()}</span>
          )}
          <button type="button" className="lm-text-button lm-source-remove-button" onClick={() => onChange((items) => items.filter((item) => item.sourceId !== draft.sourceId))}>{t.sources.remove}</button>
        </div>
        {!isBinaryDoc && (
          <label className="lm-source-video-url">
            <span className="lm-sr-only">{t.sources.videoUrlLabel}</span>
            <input
              type="url"
              aria-label={t.sources.videoUrlLabel}
              value={draft.videoUrl ?? ""}
              placeholder={t.sources.videoUrlPlaceholder}
              onChange={(event) => {
                const value = event.target.value;
                onChange((items) => updateNamedSourceVideoUrl(items, draft.sourceId, value));
              }}
            />
          </label>
        )}
        <textarea aria-label={t.sources.text} value={draft.text} placeholder={t.sources.text}
          readOnly={isBinaryDoc}
          onChange={(event) => {
            const value = event.target.value;
            onChange((items) => updateNamedSourceText(items, draft.sourceId, value));
          }}/>
        {!isBinaryDoc && draft.text.length > MAX_SOURCE_CHARS && <p role="alert" className="lm-source-warning">{t.sources.tooLarge}</p>}
        {draft.warnings?.map((warning, idx) => (
          <p key={idx} role="status" className="lm-source-warning">{warning}</p>
        ))}
        <div className="lm-source-card-heading lm-source-card-footer">
          <span role="status" className="lm-source-status">{t.sources.coverage(draft.selected.length, passages.length)}</span>
          <button type="button" className="lm-text-button" aria-expanded={expanded === draft.sourceId}
            onClick={() => setExpanded(expanded === draft.sourceId ? null : draft.sourceId)}>{t.sources.preview}</button>
        </div>
        {passages.length > 0 && draft.selected.length === 0 && <p className="lm-source-warning">{t.sources.emptyCoverage}</p>}
        {expanded === draft.sourceId && <div className="lm-source-passages">
          {passages.map((passage, index) => <label key={passage.id}>
            <input type="checkbox" checked={draft.selected.includes(index)}
              onChange={(event) => update(draft.sourceId, { selected: event.target.checked ? [...draft.selected, index] : draft.selected.filter((i) => i !== index) })}/>
            <span><strong>{passage.locator}</strong><span>{passage.quote}</span></span>
          </label>)}
        </div>}
      </section>;
    })}
    {uploadError && <p role="alert" className="lm-source-warning">{uploadError}</p>}
    <div className="lm-source-toolbar">
      <div className="lm-source-toolbar-actions">
        <button type="button" className="lm-text-button" disabled={full}
          onClick={() => {
            const created = createNamedSource();
            onChange((items) => items.length < MAX_NAMED_SOURCES ? [...items, created] : items);
          }}>{t.sources.add}</button>
        <input
          hidden
          ref={fileRef}
          type="file"
          accept=".pdf,.docx,.pptx,.xlsx,.srt,.vtt,.txt,.md"
          onChange={(event) => void handleFileUpload(event.currentTarget)}
        />
        <button
          type="button"
          className="lm-text-button"
          disabled={full}
          onClick={() => fileRef.current?.click()}
        >
          {t.sources.uploadFile}
        </button>
        {drafts.length > 0 && <>
          {query.trim().length > 0 && (
            <button
              type="button"
              className="lm-text-button"
              onClick={() => onChange((items) => selectRelevantPassages(items, query))}
            >
              {t.sources.smartSelect}
            </button>
          )}
          <button type="button" className="lm-text-button"
            onClick={() => onChange(selectBalancedPassages)}>{t.sources.balance}</button>
        </>}
      </div>
      {drafts.length > 0 && (
        <span role="status" className={`lm-source-status${count > 24 ? " lm-source-warning" : ""}`}>{t.sources.budget(count)}</span>
      )}
    </div>
  </fieldset>;
}
