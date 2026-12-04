import { useEffect, useMemo, useRef, useState } from "react";
import { FileSearch, GitBranch, Languages, Layers, Plus, Search, Share2, Sparkles, Users } from "lucide-react";
import { getIntlLocale } from "@mindmap/core/i18n";
import { OWNER_HEADER, type MindmapSummary } from "./drafts/shared.js";
import { useI18n } from "./i18n.js";
import { navigate } from "./navigation.js";
import { PERSONAL, SHARED, spacePath, type WorkspaceSummary } from "./workspace-groups.js";
import { formatRelativeTime } from "./WorkspaceMapsView.js";
import {
  buildWorkspaceCommandItems,
  stepCommandIndex,
  type WorkspaceCommandGroup,
  type WorkspaceCommandItem,
} from "./workspace-commandk.js";

interface KnowledgeHit {
  mapId: string;
  mapTitle: string;
  sheetId: string;
  topicId: string;
  title: string;
  snippet: string;
}

export function WorkspaceCommandK({ open, owner, maps, workspaces, onClose, onToggleTheme, onToggleLocale, onQuickAiCreate }: {
  open: boolean;
  owner?: string;
  maps: MindmapSummary[];
  workspaces: WorkspaceSummary[];
  onClose: () => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onQuickAiCreate: (prompt: string) => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const intlLocale = getIntlLocale(locale);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [knowledgeHits, setKnowledgeHits] = useState<KnowledgeHit[]>([]);
  const boxRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || !owner || trimmed.length < 2) {
      setKnowledgeHits([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/knowledge/search?q=${encodeURIComponent(trimmed)}&limit=8`, {
        credentials: "same-origin",
        headers: { [OWNER_HEADER]: owner },
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { results?: KnowledgeHit[] } | null) => {
          if (data && Array.isArray(data.results)) setKnowledgeHits(data.results);
        })
        .catch(() => {});
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, owner, query]);

  const items = useMemo(
    () =>
      buildWorkspaceCommandItems({
        query,
        intlLocale,
        maps,
        workspaces,
        labels: {
          myMaps: t.common.myMaps,
          sharedMaps: t.workspace.navShared,
          createWithAi: t.cmdk.createWithAi,
          newMap: t.cmdk.newMap,
          toggleTheme: t.cmdk.toggleTheme,
          toggleLang: t.cmdk.toggleLang,
          openCollection: t.cmdk.openCollection,
          switchSpace: t.cmdk.switchSpace,
          readOnly: t.common.readOnly,
          canEdit: t.common.canEdit,
          workspaceSharedMeta: t.cmdk.workspaceSharedMeta,
        },
        formatTime: (updatedAt) => formatRelativeTime(updatedAt, locale),
      }),
    [query, intlLocale, maps, workspaces, t, locale],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const target = returnFocusRef.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const clampedIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : -1;

  useEffect(() => {
    if (!open || clampedIndex < 0) return;
    itemRefs.current[clampedIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, clampedIndex]);

  if (!open) return null;

  const runItem = (item: WorkspaceCommandItem) => {
    onClose();
    if (item.kind === "ai" && item.prompt) void onQuickAiCreate(item.prompt);
    else if (item.kind === "map" && item.mapId) navigate(`/app/mindmaps/${item.mapId}`);
    else if (item.kind === "new-map") navigate("/app");
    else if (item.kind === "theme") onToggleTheme();
    else if (item.kind === "locale") onToggleLocale();
    else if (item.kind === "space" && item.spaceId) navigate(spacePath(item.spaceId));
  };

  const renderIcon = (item: WorkspaceCommandItem) => {
    if (item.kind === "ai") return <Sparkles size={14}/>;
    if (item.kind === "map") return <GitBranch size={13}/>;
    if (item.kind === "new-map") return <Plus size={13}/>;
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
  };

  const activeItem = clampedIndex >= 0 ? items[clampedIndex] : undefined;
  let lastGroup: WorkspaceCommandGroup | null = null;

  return <div className="lm-cmdk-overlay" onClick={onClose}>
    <div
      ref={boxRef}
      className="lm-cmdk-box"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "Tab" || !boxRef.current) return;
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
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.cmdk.placeholder}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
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
      <div id="lm-cmdk-listbox" className="lm-cmdk-list">
        {items.map((item, idx) => {
          const showHeading = item.group !== lastGroup;
          lastGroup = item.group;
          const isSelected = idx === clampedIndex;
          return (
            <div key={item.id}>
              {showHeading && <div className="lm-cmdk-group-title">{groupTitles[item.group]}</div>}
              <button
                ref={(el) => { itemRefs.current[idx] = el; }}
                id={`lm-cmdk-opt-${item.id}`}
                type="button"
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
        {knowledgeHits.length > 0 && (
          <div>
            <div className="lm-cmdk-group-title">
              {locale === "zh" ? `跨图节点命中 (${knowledgeHits.length})` : `Knowledge Matches (${knowledgeHits.length})`}
            </div>
            {knowledgeHits.map((hit) => (
              <button
                key={`${hit.mapId}:${hit.sheetId}:${hit.topicId}`}
                type="button"
                className="lm-cmdk-item"
                onClick={() => {
                  onClose();
                  navigate(`/app/mindmaps/${hit.mapId}?topic=${encodeURIComponent(hit.topicId)}`);
                }}
              >
                <FileSearch size={13} />
                <span>{hit.title}</span>
                <small>{hit.mapTitle}</small>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  </div>;
}
