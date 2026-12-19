import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { getPaletteLabel, getSkeletonInfo, getTemplateInfo } from "@mindmap/core/i18n";
import { TEMPLATES, type MindmapDocument, type MindmapTemplate } from "@mindmap/core";
import { useI18n } from "./i18n.js";
import { MapThumbnail } from "./MapThumbnail.js";
import type { UiTheme } from "./ui.js";

export function TemplatePickerDialog({ open, theme, onClose, onSelect }: {
  open: boolean;
  theme: UiTheme;
  onClose: () => void;
  onSelect: (document: MindmapDocument) => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const templates = useMemo(() => open ? TEMPLATES.map(template => {
    const info = getTemplateInfo(template.id, locale, template);
    const skeleton = getSkeletonInfo(template.skeletonId, locale);
    const style = `${skeleton.name} · ${getPaletteLabel(template.paletteId, locale)}`;
    const search = [info.name, info.description, style, template.structure, ...(skeleton.keywords ?? [])].join(" ").toLocaleLowerCase(locale);
    return { template, info, style, search, doc: template.create() };
  }) : [], [open, locale]);
  const matches = templates.filter(item => item.search.includes(query.trim().toLocaleLowerCase(locale)));

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) {
      setError("");
      setBusyId(null);
      setQuery("");
      if (!node.open) node.showModal();
    } else if (node.open) {
      node.close();
    }
  }, [open]);

  async function handleSelect(template: MindmapTemplate) {
    if (busyId) return;
    setBusyId(template.id);
    setError("");
    try {
      const doc = template.create();
      await onSelect(doc);
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.home.createError);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="lm-modal lm-template-picker-modal"
      aria-labelledby="lm-template-picker-title"
      onClose={onClose}
    >
      {open && (
        <div className="lm-modal-inner">
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">{t.home.templatePickerEyebrow}</span>
              <h2 id="lm-template-picker-title">{t.home.templatePickerTitle}</h2>
            </div>
            <button
              type="button"
              className="lm-icon-button-sm"
              aria-label={t.common.close}
              disabled={busyId !== null}
              onClick={() => dialog.current?.close()}
            >
              <X size={15} />
            </button>
          </div>
          <div className="lm-template-picker-tools">
            <p className="lm-modal-description">{t.home.templatePickerDesc}</p>
            <label>
              <Search size={15} aria-hidden="true" />
              <input type="search" value={query} aria-label={`${t.workspace.navSearch} · ${t.home.templates}`}
                placeholder={t.workspace.navSearch} onChange={event => setQuery(event.target.value)} />
              <span aria-live="polite">{matches.length} / {templates.length}</span>
            </label>
          </div>
          {error && <p className="lm-form-error" role="alert">{error}</p>}
          {!matches.length && <p className="lm-modal-description" role="status">{t.mapList.emptyFilteredDesc}</p>}
          <div className="lm-template-picker-grid" role="list" aria-busy={busyId !== null}>
            {matches.map(({ template, info, style, doc }) => (
              <div key={template.id} role="listitem">
                <button type="button" className="lm-template-picker-card" disabled={busyId !== null}
                  onClick={() => void handleSelect(template)}>
                  <span className="lm-template-preview" aria-hidden="true">
                    <MapThumbnail doc={doc} appearance={theme} cacheKey={`builtin:${locale}:${template.id}`} />
                  </span>
                  <span className="lm-template-details">
                    <strong>{info.name}</strong>
                    <span className="lm-template-description">{info.description}</span>
                    <span className="lm-template-style">{style}</span>
                  </span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </dialog>
  );
}
