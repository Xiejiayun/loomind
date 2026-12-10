import { useEffect, useRef, useState } from "react";
import { LayoutGrid, X } from "lucide-react";
import { getTemplateInfo } from "@mindmap/core/i18n";
import { getThemePalette, hex8ToCss, TEMPLATES, type MindmapDocument, type MindmapTemplate } from "@mindmap/core";
import { useI18n } from "./i18n.js";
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

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) {
      setError("");
      setBusyId(null);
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
      dialog.current?.close();
      await onSelect(doc);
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
              onClick={() => dialog.current?.close()}
            >
              <X size={15} />
            </button>
          </div>
          <p className="lm-modal-description">{t.home.templatePickerDesc}</p>
          {error && <p className="lm-form-error" role="alert">{error}</p>}
          <div className="lm-template-picker-grid" role="list">
            {TEMPLATES.map((tpl) => {
              const info = getTemplateInfo(tpl.id, locale, { name: tpl.name, description: tpl.description });
              const palette = getThemePalette(
                { paletteId: tpl.paletteId, skeletonId: tpl.skeletonId, handdrawn: false, rainbowBranches: true },
                theme,
              );
              const swatches = [palette.rootFill, ...palette.branches.slice(0, 3)].map(hex8ToCss);
              return (
                <button
                  key={tpl.id}
                  type="button"
                  role="listitem"
                  className="lm-template-picker-card"
                  disabled={busyId !== null}
                  onClick={() => void handleSelect(tpl)}
                >
                  <div className="lm-template-picker-head">
                    <span className="lm-template-picker-badge">
                      <LayoutGrid size={11} aria-hidden="true" />
                      {tpl.structure}
                    </span>
                    <span className="lm-template-swatches" aria-hidden="true">
                      {swatches.map((color, idx) => (
                        <span key={idx} className="lm-template-swatch" style={{ backgroundColor: color }} />
                      ))}
                    </span>
                  </div>
                  <strong>{info.name}</strong>
                  <p>{info.description}</p>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </dialog>
  );
}
