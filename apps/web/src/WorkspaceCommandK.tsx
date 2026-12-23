import { useEffect, useMemo, useRef, useState } from "react";
import { FileSearch, FileUp, GitBranch, Languages, Layers, LayoutGrid, Plus, Search, Share2, Sparkles, Users } from "lucide-react";
import { getIntlLocale, setLocale } from "@mindmap/core/i18n";
import type { MindmapSummary } from "./drafts/shared.js";
import { KnowledgePager, useKnowledgePages } from "./KnowledgePager.js";
import { useI18n } from "./i18n.js";
import { isImeComposingEvent } from "./input-guards.js";
import { navigate } from "./navigation.js";
import { PERSONAL, SHARED, type WorkspaceSummary } from "./workspace-groups.js";
import { formatRelativeTime } from "./WorkspaceMapsView.js";
import {
  buildWorkspaceCommandItems,
  clampCommandIndex,
  commandOptionDomId,
  commandTargetPath,
  stepCommandIndex,
  type WorkspaceCommandGroup,
  type WorkspaceCommandItem,
} from "./workspace-commandk.js";

export function WorkspaceCommandK({ open, owner, maps, workspaces, showShared = true, onClose, onToggleTheme, onToggleLocale, onQuickAiCreate, onImportFile, onOpenTemplates }: {
  open: boolean;
  owner?: string;
  maps: MindmapSummary[];
  workspaces: WorkspaceSummary[];
  showShared?: boolean;
  onClose: () => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onQuickAiCreate: (prompt: string) => Promise<void>;
  onImportFile?: () => void;
  onOpenTemplates?: () => void;
}) {
  const { locale, t } = useI18n();
  const intlLocale = getIntlLocale(locale);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const trimmed = query.trim();
  const searching = open && owner && trimmed.length >= 2;
  const knowledge = useKnowledgePages("results", owner,
    searching ? `/api/knowledge/search?q=${encodeURIComponent(trimmed)}&limit=8` : undefined);
  const knowledgeHits = knowledge.entries;
  const boxRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const items = useMemo(
    () =>
      buildWorkspaceCommandItems({
        query,
        intlLocale,
        maps,
        workspaces,
        showShared,
        knowledgeHits,
        labels: {
          myMaps: t.common.myMaps,
          sharedMaps: t.workspace.navShared,
          createWithAi: t.cmdk.createWithAi,
          newMap: t.cmdk.newMap,
          ...(onImportFile ? { importFile: t.cmdk.importFile } : {}),
          ...(onOpenTemplates ? { browseTemplates: t.cmdk.browseTemplates } : {}),
          toggleTheme: t.cmdk.toggleTheme,
          toggleLang: t.cmdk.toggleLang,
          switchToLang: t.cmdk.switchToLang,
          currentLocale: locale,
          openCollection: t.cmdk.openCollection,
          switchSpace: t.cmdk.switchSpace,
          readOnly: t.common.readOnly,
          canEdit: t.common.canEdit,
          workspaceSharedMeta: t.cmdk.workspaceSharedMeta,
        },
        formatTime: (updatedAt) => formatRelativeTime(updatedAt, locale),
      }),
    [query, intlLocale, maps, workspaces, showShared, knowledgeHits, t, locale, onImportFile, onOpenTemplates],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    const opener = document.activeElement;
    const dialog = boxRef.current;
    inputRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const focused = document.activeElement;
      if (opener instanceof HTMLElement && opener.isConnected && (focused === document.body || dialog?.contains(focused))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const clampedIndex = clampCommandIndex(activeIndex, items.length);

  useEffect(() => {
    itemRefs.current.length = items.length;
  }, [items.length]);

  useEffect(() => {
    if (!open || clampedIndex < 0) return;
    itemRefs.current[clampedIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, clampedIndex]);

  if (!open) return null;

  const runItem = (item: WorkspaceCommandItem) => {
    onClose();
    if (item.kind === "ai" && item.prompt) {
      void onQuickAiCreate(item.prompt);
      return;
    }
    if (item.kind === "import-file") {
      onImportFile?.();
      return;
    }
    if (item.kind === "templates") {
      onOpenTemplates?.();
      return;
    }
    if (item.kind === "theme") {
      onToggleTheme();
      return;
    }
    if (item.kind === "locale") {
      if (item.targetLocale) setLocale(item.targetLocale);
      else onToggleLocale();
      return;
    }
    const targetPath = commandTargetPath(item);
    if (targetPath) navigate(targetPath);
  };

  const renderIcon = (item: WorkspaceCommandItem) => {
    if (item.kind === "ai") return <Sparkles size={14}/>;
    if (item.kind === "map") return <GitBranch size={13}/>;
    if (item.kind === "knowledge") return <FileSearch size={13}/>;
    if (item.kind === "new-map") return <Plus size={13}/>;
    if (item.kind === "import-file") return <FileUp size={13}/>;
    if (item.kind === "templates") return <LayoutGrid size={13}/>;
    if (item.kind === "theme") return <Sparkles size={13}/>;
    if (item.kind === "locale") return <Languages size={13}/>;
    if (item.spaceId === PERSONAL) return <Layers size={13}/>;
    if (item.spaceId === SHARED) return <Share2 size={13}/>;
    return <Users size={13}/>;
  };

  const groupTitles: Record<WorkspaceCommandGroup, string> = {
    ai: t.cmdk.groupAi,
    maps: t.cmdk.groupMaps,
    actions: t.cmdk.groupActions,
    knowledge: t.cmdk.knowledgeMatches(knowledgeHits.length),
  };

  const activeItem = clampedIndex >= 0 ? items[clampedIndex] : undefined;
  const activeOptionId = activeItem ? commandOptionDomId(activeItem.id) : undefined;
  let lastGroup: WorkspaceCommandGroup | null = null;

  return <div className="lm-cmdk-overlay" onClick={onClose}>
    <div
      ref={boxRef}
      className="lm-cmdk-box"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "Tab" || e.defaultPrevented || isImeComposingEvent(e.nativeEvent) || !boxRef.current) return;
        const focusable = Array.from(
          boxRef.current.querySelectorAll<HTMLElement>('input, button:not([disabled])'),
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t.cmdk.dialogAria}
    >
      <div className="lm-cmdk-input-row">
        <Search size={15}/>
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded="true"
          aria-controls="lm-cmdk-listbox"
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.cmdk.placeholder}
          onKeyDown={(e) => {
            if (e.defaultPrevented || isImeComposingEvent(e.nativeEvent)) return;
            const next = stepCommandIndex(clampedIndex < 0 ? 0 : clampedIndex, e.key, items.length);
            if (next !== null) {
              e.preventDefault();
              setActiveIndex(next);
              return;
            }
            if (e.key === "Enter" && activeItem) {
              e.preventDefault();
              runItem(activeItem);
            }
          }}
        />
      </div>
      <div id="lm-cmdk-listbox" role="listbox" aria-label={t.cmdk.dialogAria} className="lm-cmdk-list">
        {items.map((item, idx) => {
          const showHeading = item.group !== lastGroup;
          lastGroup = item.group;
          const isSelected = idx === clampedIndex;
          return (
            <div key={item.id}>
              {showHeading && <div className="lm-cmdk-group-title">{groupTitles[item.group]}</div>}
              <button
                ref={(el) => { itemRefs.current[idx] = el; }}
                id={commandOptionDomId(item.id)}
                type="button"
                role="option"
                aria-selected={isSelected}
                aria-current={isSelected ? "true" : undefined}
                className={`lm-cmdk-item${item.accent ? " is-accent" : ""}${isSelected ? " is-selected" : ""}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => runItem(item)}
              >
                {renderIcon(item)}
                <span>{item.label}</span>
                {item.meta && <small>{item.meta}</small>}
              </button>
            </div>
          );
        })}
      </div>
      {searching && <KnowledgePager page={knowledge} search />}
    </div>
  </div>;
}
