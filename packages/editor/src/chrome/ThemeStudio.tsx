import { useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { Check, Images, RotateCcw, SlidersHorizontal, Star, SwatchBook, X } from "lucide-react";
import {
  applyThemePatch, createThemeCommand, getPaletteLabel, getSkeleton, getSkeletonInfo, getThemePalette,
  type MindmapCommand, type MindmapThemeConfig, type MindmapTopic, type TextMeasurer,
} from "@loomind/core";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { showsIllustrations, useArtworkStatus } from "../ArtworkStatus.js";
import { ThemeIllustrations } from "./ThemeIllustrations.js";
import { ThemeMapPreview } from "./ThemeMapPreview.js";
import { ThemeMixer } from "./ThemeMixer.js";
import { ThemePreview } from "./ThemePreview.js";
import { readFavoriteThemes, themeCards, themeKey, toggleFavoriteTheme } from "./theme-studio.js";

interface ThemeStudioProps {
  measurer: TextMeasurer;
  isDark: boolean;
  appearance?: "dark" | "light";
  initialArtTopicId?: string;
  onClose: () => void;
  onApplied: () => void;
}

const filters = ["all", "light", "dark", "saved"] as const;

function ThemeLibrary({ selected, appearance, favorites, onSelect }: {
  selected: MindmapThemeConfig;
  appearance?: "dark" | "light";
  favorites: MindmapThemeConfig[];
  onSelect: (theme: MindmapThemeConfig) => void;
}) {
  const { t, locale } = useEditorI18n();
  const text = t.format.studio;
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const activeKey = themeKey(selected);
  const themes = filter === "saved" ? favorites : themeCards(selected)
    .filter(preset => filter === "all" || getThemePalette(preset, appearance).isDark === (filter === "dark"));
  return (
    <>
      <div className="lm-studio-filters" role="group" aria-label={text.browse}>
        {filters.map(kind => (
          <button key={kind} type="button" aria-pressed={kind === filter} onClick={() => setFilter(kind)}>
            {kind === "saved" && <Star size={13} aria-hidden="true" />}{text[kind]}
          </button>
        ))}
      </div>
      <div className="lm-studio-grid" key={filter} role="group" aria-label={t.format.themePresets}>
        {!themes.length && <p className="col-span-full m-auto max-w-56 p-4 text-center leading-relaxed text-[var(--lm-text-secondary)]">{text.empty}</p>}
        {themes.map(preset => {
          const key = themeKey(preset);
          const active = key === activeKey;
          const name = getSkeletonInfo(preset.skeletonId, locale).name;
          const palette = getPaletteLabel(preset.paletteId, locale);
          return (
            <button type="button" key={filter === "saved" ? key : preset.skeletonId} className="lm-studio-card" aria-pressed={active} onClick={() => onSelect(preset)}
              title={`${name} · ${palette}`}>
              <ThemePreview preset={preset} appearance={appearance} />
              <span className="flex items-center justify-between gap-1">
                <strong className="truncate">{name}</strong>{active && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
              </span>
              <span className="block truncate text-[11px] text-[var(--lm-text-secondary)]">{palette}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

export function ThemeStudio({ measurer, isDark, appearance, initialArtTopicId, onClose, onApplied }: ThemeStudioProps) {
  const { t, locale } = useEditorI18n();
  const text = t.format.studio;
  const doc = useMindmapStore(state => state.doc);
  const selectedId = useMindmapStore(state => state.selectedTopicIds[0]);
  const dispatch = useMindmapStore(state => state.dispatch);
  const sheet = doc.sheets.find(item => item.id === doc.activeSheetId) ?? doc.sheets[0];
  const opener = useRef<HTMLElement | null>(null);
  const [tab, setTab] = useState(initialArtTopicId ? "art" : "library");
  const [artTopic, setArtTopic] = useState(() => sheet.rootTopic.children.find(item => item.id === (initialArtTopicId ?? selectedId))?.id ?? sheet.rootTopic.id);
  const [patch, setPatch] = useState<Partial<MindmapThemeConfig> | null>(null);
  const [edits, setEdits] = useState(() => new Map<string, MindmapTopic["illustrationId"]>());
  const [allSheets, setAllSheets] = useState(false);
  const [original, setOriginal] = useState(false);
  const [favorites, setFavorites] = useState<MindmapThemeConfig[] | null>(() => {
    try { return readFavoriteThemes(); } catch { return null; }
  });
  const [saveFailed, setSaveFailed] = useState(false);

  const base = useMemo(() => applyThemePatch(doc.theme, sheet.theme), [doc.theme, sheet.theme]);
  const draft = useMemo(() => patch ? applyThemePatch(base, patch) : base, [base, patch]);
  const artEnabled = showsIllustrations(draft);
  const previewDoc = useMemo(() => {
    if (!artEnabled || !edits.size) return doc;
    const update = (topic: MindmapTopic) => edits.has(topic.id) ? { ...topic, illustrationId: edits.get(topic.id) } : topic;
    const rootTopic = { ...update(sheet.rootTopic), children: sheet.rootTopic.children.map(update) };
    return { ...doc, sheets: [{ ...sheet, rootTopic }] };
  }, [doc, sheet, artEnabled, edits]);
  const draftKey = themeKey(draft);
  const themeChanged = draftKey !== themeKey(base) || (allSheets && (
    themeKey(doc.theme) !== draftKey || doc.sheets.some(item => item.theme && themeKey(applyThemePatch(doc.theme, item.theme)) !== draftKey)
  ));
  const changed = themeChanged || (artEnabled && edits.size > 0);
  const visible = original ? base : draft;
  const previewNeedsArt = showsIllustrations(visible);
  const artworkStatus = useArtworkStatus(previewNeedsArt || tab === "art");
  const hideArtwork = previewNeedsArt && !!artworkStatus;
  const previewTheme = useMemo(() => hideArtwork ? { ...visible, showIllustrations: false } : visible, [hideArtwork, visible]);
  const info = getSkeletonInfo(visible.skeletonId, locale);
  const saved = favorites?.some(item => themeKey(item) === themeKey(visible));
  const saveLabel = saved ? text.remove : text.save;

  function choose(next: Partial<MindmapThemeConfig> | null) {
    setPatch(next);
    setOriginal(false);
  }

  function customize(delta: Partial<MindmapThemeConfig>) {
    choose(applyThemePatch(patch ?? {}, delta));
  }

  function pick(topicId: string, choice: MindmapTopic["illustrationId"]) {
    const source = topicId === sheet.rootTopic.id ? sheet.rootTopic : sheet.rootTopic.children.find(item => item.id === topicId);
    const next = new Map(edits);
    if (source?.illustrationId === choice) next.delete(topicId);
    else next.set(topicId, choice);
    setEdits(next);
    setOriginal(false);
  }

  function apply() {
    const changes = allSheets ? { ...draft, showIllustrations: draft.showIllustrations ?? true } : patch;
    const commands: MindmapCommand[] = [];
    if (changes && themeChanged) {
      const command = createThemeCommand(doc, sheet.id, changes, allSheets ? "all" : "current");
      commands.push(...(command.type === "batch" ? command.commands : [command]));
    }
    if (artEnabled) {
      for (const [topicId, illustrationId] of edits) {
        commands.push({ type: "topic/setIllustration", sheetId: sheet.id, topicId, illustrationId });
      }
    }
    if (commands.length && !dispatch(commands.length === 1 ? commands[0] : { type: "batch", commands })) onApplied();
  }

  function save() {
    try {
      setFavorites(toggleFavoriteTheme(visible));
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-sm" />
        <Dialog.Content data-editor-theme={isDark ? "dark" : "light"} className="lm-editor-theme lm-theme-studio"
          onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
          onCloseAutoFocus={event => {
            if (opener.current?.isConnected) {
              event.preventDefault();
              opener.current.focus({ preventScroll: true });
            }
          }}
          onKeyDown={event => event.stopPropagation()}>
          <header>
            <SwatchBook className="size-5 shrink-0 text-[var(--lm-iris)]" aria-hidden="true" />
            <Dialog.Title className="shrink-0 text-base font-semibold">{text.title}</Dialog.Title>
            <Dialog.Description className="truncate border-l border-[var(--lm-border-strong)] pl-3 text-[var(--lm-text-secondary)]">{sheet.title}</Dialog.Description>
            <Dialog.Close className="lm-studio-icon ml-auto" aria-label={t.closeDialog}><X size={18} /></Dialog.Close>
          </header>
          <div className="lm-studio-body">
            <section className="lm-studio-stage">
              {hideArtwork && tab !== "art" ? artworkStatus : (
                <ThemeMapPreview doc={original ? doc : previewDoc} measurer={measurer} theme={previewTheme} appearance={appearance}
                  original={original} onCompare={setOriginal} editingTopic={tab === "art" ? artTopic : undefined}
                  onSelectTopic={artEnabled && !original && !hideArtwork ? id => { setArtTopic(id); setTab("art"); } : undefined} />
              )}
              <div className="lm-studio-caption">
                <div className="min-w-0" aria-live="polite" aria-atomic="true">
                  <div className="truncate font-semibold">{info.name} · {getPaletteLabel(visible.paletteId, locale)}</div>
                  <div className="mt-1 truncate text-[var(--lm-text-secondary)] max-md:hidden">{info.description}</div>
                </div>
                <button type="button" className="lm-studio-icon" onClick={save} aria-pressed={Boolean(saved)} aria-label={saveLabel} title={saveLabel}>
                  <Star size={18} fill={saved ? "currentColor" : "none"} />
                </button>
              </div>
              {(saveFailed || !favorites) && <p role="alert" className="px-3 pb-2 text-[var(--lm-text-secondary)]">{text.storageError}</p>}
            </section>
            <Tabs.Root value={tab} onValueChange={setTab} className="lm-studio-sidebar">
              <Tabs.List aria-label={text.title} className="lm-studio-tabs">
                <Tabs.Trigger value="library"><SwatchBook size={15} />{text.browse}</Tabs.Trigger>
                <Tabs.Trigger value="mix"><SlidersHorizontal size={15} />{text.customize}</Tabs.Trigger>
                <Tabs.Trigger value="art"><Images size={15} />{text.artwork}</Tabs.Trigger>
              </Tabs.List>
              <Tabs.Content forceMount value="library" className="lm-studio-library">
                <ThemeLibrary selected={draft} appearance={appearance} favorites={favorites ?? []} onSelect={choose} />
              </Tabs.Content>
              <Tabs.Content value="mix" className="min-h-0 overflow-y-auto overscroll-contain">
                <ThemeMixer theme={draft} appearance={appearance} onChange={customize} />
              </Tabs.Content>
              <Tabs.Content value="art" className="lm-studio-library">
                {tab === "art" && (artworkStatus ??
                  <ThemeIllustrations root={previewDoc === doc ? sheet.rootTopic : previewDoc.sheets[0].rootTopic}
                    topicId={artTopic} onSelectTopic={setArtTopic} enabled={artEnabled} onPick={pick}
                    onEnable={() => customize({ ...(getSkeleton(draft.skeletonId).illustrations ? {} : { skeletonId: "illustrated-journal" }), showIllustrations: true })} />
                )}
              </Tabs.Content>
            </Tabs.Root>
          </div>
          <footer>
            <button type="button" aria-label={text.reset} title={text.reset} disabled={!patch && !allSheets && !edits.size}
              onClick={() => { choose(null); setAllSheets(false); setEdits(new Map()); }}>
              <RotateCcw size={15} /><span className="max-md:hidden">{text.reset}</span>
            </button>
            {doc.sheets.length > 1 && <label className="flex items-center gap-2">
              <input type="checkbox" checked={allSheets} onChange={event => { setAllSheets(event.target.checked); setOriginal(false); }} />
              {text.allSheets}
            </label>}
            <Dialog.Close className="ml-auto">{t.cancel}</Dialog.Close>
            <button type="button" className="lm-studio-apply" disabled={original || !changed || (artEnabled && !!artworkStatus)} onClick={apply}>
              <Check size={15} />{text.apply}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
