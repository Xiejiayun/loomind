import { useEffect, useId, useMemo, useRef, useState } from "react";
import { LayoutGrid, X } from "lucide-react";
import type { MindmapStructure, MindmapTemplate } from "@mindmap/core";
import {
  getStructureLabel,
  listBuiltinTemplates,
} from "./home-composer.js";
import { useI18n } from "./i18n.js";
import { MapThumbnail } from "./MapThumbnail.js";
import type { UiTheme } from "./ui.js";

const STRUCTURE_ORDER: MindmapStructure[] = [
  "mindmap",
  "logic",
  "timeline",
  "treeTable",
  "matrix",
  "fishbone",
  "brace",
  "org",
  "indented",
];

export function TemplatePickerDialog({
  open,
  theme,
  busy = false,
  onSelectTemplate,
  onClose,
}: {
  open: boolean;
  theme: UiTheme;
  busy?: boolean;
  onSelectTemplate: (template: MindmapTemplate) => Promise<void> | void;
  onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const templates = useMemo(() => listBuiltinTemplates(), []);
  const [filter, setFilter] = useState<MindmapStructure | "all">("all");
  const [selectingId, setSelectingId] = useState<string | null>(null);

  const previewDocs = useMemo(
    () => new Map(templates.map((tpl) => [tpl.id, tpl.create()])),
    [templates],
  );

  const filtered = useMemo(
    () => (filter === "all" ? templates : templates.filter((tpl) => tpl.structure === filter)),
    [templates, filter],
  );

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) {
      setSelectingId(null);
      if (!node.open) node.showModal();
    } else if (node.open) {
      node.close();
    }
  }, [open]);

  async function handleChoose(template: MindmapTemplate) {
    if (busy || selectingId) return;
    setSelectingId(template.id);
    try {
      await onSelectTemplate(template);
      if (dialog.current?.open) dialog.current.close();
      else onClose();
    } finally {
      setSelectingId(null);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="lm-modal lm-template-modal"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (!busy && !selectingId && event.target === dialog.current) dialog.current?.close();
      }}
      onClose={onClose}
    >
      {open && (
        <div className="lm-modal-inner lm-template-modal-inner">
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">{t.home.templateModalEyebrow}</span>
              <h2 id={titleId}>{t.home.templateModalTitle}</h2>
            </div>
            <button
              type="button"
              className="lm-icon-button-sm"
              aria-label={t.common.close}
              disabled={busy || selectingId !== null}
              onClick={() => dialog.current?.close()}
            >
              <X size={15} />
            </button>
          </div>
          <p className="lm-modal-description">{t.home.templateModalDesc}</p>

          <div className="lm-template-filters" role="tablist" aria-label={t.home.structureChipAria}>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "all"}
              className={`lm-template-filter-pill ${filter === "all" ? "is-active" : ""}`}
              onClick={() => setFilter("all")}
            >
              <LayoutGrid size={12} aria-hidden="true" />
              {t.home.templateFilterAll} ({templates.length})
            </button>
            {STRUCTURE_ORDER.map((structure) => {
              const count = templates.filter((item) => item.structure === structure).length;
              if (count === 0) return null;
              return (
                <button
                  key={structure}
                  type="button"
                  role="tab"
                  aria-selected={filter === structure}
                  className={`lm-template-filter-pill ${filter === structure ? "is-active" : ""}`}
                  onClick={() => setFilter(structure)}
                >
                  {getStructureLabel(structure, locale)} ({count})
                </button>
              );
            })}
          </div>

          <div className="lm-template-grid" role="list">
            {filtered.map((template) => {
              const doc = previewDocs.get(template.id);
              const isPicking = selectingId === template.id;
              return (
                <button
                  key={template.id}
                  type="button"
                  role="listitem"
                  className="lm-template-card"
                  disabled={busy || selectingId !== null}
                  onClick={() => void handleChoose(template)}
                >
                  <div className="lm-template-thumb">
                    {doc && <MapThumbnail doc={doc} appearance={theme} />}
                    <span className="lm-template-structure-badge">
                      {getStructureLabel(template.structure, locale)}
                    </span>
                  </div>
                  <div className="lm-template-card-body">
                    <div className="lm-template-card-head">
                      <strong>{template.name}</strong>
                      <span className="lm-template-use-tag">
                        {isPicking ? t.home.creating : t.home.templateUseBtn}
                      </span>
                    </div>
                    <p>{template.description}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </dialog>
  );
}
