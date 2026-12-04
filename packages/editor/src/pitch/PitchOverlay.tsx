import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Eye, EyeOff, FileText, Layers, ListOrdered, RotateCcw, X } from "lucide-react";
import { collectAllTopics, getThemePalette, hex8ToCss, richTextToPlainText, type PitchStorySlideConfig } from "@loomind/core";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { buildDefaultPitchPlan, compilePitchDeck } from "./compiler.js";
import { exportPitchToPptx } from "./pptx-export.js";
import { useExportAction } from "../use-export-action.js";

export const PitchOverlay: React.FC<{ appearance?: "dark" | "light" }> = ({ appearance }) => {
  const pitchMode = useMindmapStore((s) => s.pitchMode);
  if (!pitchMode) return null;
  return <PitchOverlayContent appearance={appearance} />;
};

const PitchOverlayContent: React.FC<{ appearance?: "dark" | "light" }> = ({ appearance }) => {
  const pitchMode = true;
  const setPitchMode = useMindmapStore((s) => s.setPitchMode);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const doc = useMindmapStore((s) => s.doc);
  const { locale, t } = useEditorI18n();
  const isZh = locale === "zh";

  const [slideIdx, setSlideIdx] = useState(0);
  const [revealStep, setRevealStep] = useState(1);
  const [notesOpen, setNotesOpen] = useState(false);
  const [directorOpen, setDirectorOpen] = useState(false);
  const { status, runExport } = useExportAction();
  const rootRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const slides = useMemo(() => compilePitchDeck(doc, undefined, locale), [doc, locale]);
  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const topicMap = useMemo(() => collectAllTopics(sheet), [sheet]);
  const palette = getThemePalette({ ...doc.theme, ...sheet.theme }, appearance);

  const activePlan: PitchStorySlideConfig[] = useMemo(
    () => (sheet.pitchPlan && sheet.pitchPlan.slides.length > 0 ? sheet.pitchPlan.slides : buildDefaultPitchPlan(doc, sheet.id)),
    [sheet.pitchPlan, doc, sheet.id],
  );

  const updatePlan = (nextSlides: PitchStorySlideConfig[] | null) => {
    dispatch({
      type: "sheet/setPitchPlan",
      sheetId: sheet.id,
      pitchPlan: nextSlides && nextSlides.length > 0 ? { slides: nextSlides } : null,
    });
  };

  const movePlanSlide = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= activePlan.length) return;
    const copy = activePlan.slice();
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    updatePlan(copy);
  };

  const toggleHidePlanSlide = (index: number) => {
    const copy = activePlan.map((item, i) => (i === index ? { ...item, hidden: !item.hidden } : item));
    updatePlan(copy);
  };

  const toggleDeepPlanSlide = (index: number) => {
    const copy = activePlan.map((item, i) =>
      i === index ? { ...item, includeDeepChildren: !item.includeDeepChildren } : item,
    );
    updatePlan(copy);
  };

  useEffect(() => {
    if (pitchMode) {
      setSlideIdx(0);
      setRevealStep(1);
      setNotesOpen(false);
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
      return () => {
        if (returnFocusRef.current?.isConnected) {
          returnFocusRef.current.focus({ preventScroll: true });
        }
      };
    }
  }, [pitchMode]);

  useEffect(() => {
    if (!pitchMode || slides.length === 0) return;
    const current = slides[slideIdx];
    const maxSteps = Math.max(1, current?.bullets.length ?? 1);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPitchMode(false);
      } else if (e.key === "n" || e.key === "N") {
        setNotesOpen((v) => !v);
      } else if (e.key === "ArrowRight" || e.key === " ") {
        e.preventDefault();
        if (current?.layout !== "cover" && current?.layout !== "toc-grid" && revealStep < maxSteps) {
          setRevealStep((s) => s + 1);
        } else if (slideIdx < slides.length - 1) {
          setSlideIdx((i) => i + 1);
          setRevealStep(1);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (slideIdx > 0) {
          setSlideIdx((i) => i - 1);
          setRevealStep(99);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pitchMode, slides, slideIdx, revealStep, setPitchMode]);

  if (!pitchMode || slides.length === 0) return null;
  const slide = slides[Math.min(slideIdx, slides.length - 1)];
  const accentCss = hex8ToCss(palette.branches[slide.accentIndex % palette.branches.length]);

  const progressPct = ((slideIdx + 1) / Math.max(1, slides.length)) * 100;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t.toolbar.pitchTitle}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden outline-none"
      style={{
        backgroundColor: hex8ToCss(palette.canvasBg),
        color: hex8ToCss(palette.textPrimary),
      }}
    >
      {/* Top Progress Bar */}
      <div className="h-1 w-full bg-black/5">
        <div
          className="h-full transition-all duration-300"
          style={{ width: `${progressPct}%`, backgroundColor: accentCss }}
        />
      </div>

      {/* Top HUD */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3 text-xs sm:px-8 sm:py-4">
        <div className="rounded-full bg-black/5 px-3 py-1 font-mono font-semibold opacity-80">
          {slideIdx + 1} / {slides.length}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDirectorOpen((v) => !v)}
            className="flex items-center gap-1 rounded-full border border-current/20 px-3 py-1 hover:bg-black/5"
          >
            <ListOrdered className="h-3.5 w-3.5" /> {isZh ? "导演大纲" : "Director"}
          </button>
          <button
            type="button"
            onClick={() => setNotesOpen((v) => !v)}
            className="flex items-center gap-1 rounded-full border border-current/20 px-3 py-1 hover:bg-black/5"
          >
            <FileText className="h-3.5 w-3.5" /> {t.pitch.notesBtn}
          </button>
          <button
            type="button"
            disabled={status === "exporting"}
            onClick={() => void runExport(() => exportPitchToPptx(doc, `${sheet.title.replace(/[\\/:*?"<>|]/g, "_") || "mindmap"}.pptx`, slides))}
            className="flex items-center gap-1 rounded-full border border-current/20 px-3 py-1 hover:bg-black/5 disabled:cursor-wait disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" /> {t.pitch.exportPptx}
          </button>
          <button
            type="button"
            onClick={() => setPitchMode(false)}
            className="rounded-full p-1.5 hover:bg-black/10"
            title={t.pitch.exitTitle}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {status === "exporting" && <p role="status" className="px-8 text-xs">{t.exportModal.exporting}</p>}
      {status === "success" && <p role="status" className="px-8 text-xs">{t.exportModal.downloadStarted}</p>}
      {status === "error" && <p role="alert" className="px-8 text-xs">{t.exportModal.exportError}</p>}

      {/* Main Slide Canvas + Optional Director's Cut Storyline Drawer */}
      <div className="relative flex min-h-0 flex-1 overflow-y-auto px-5 pb-20 pt-4 sm:px-12">
        {directorOpen && (
          <aside
            aria-label={isZh ? "导演叙事大纲" : "Director Storyline"}
            className="fixed left-4 top-16 bottom-16 z-50 flex w-72 flex-col overflow-hidden rounded-2xl border border-current/15 bg-black/15 p-3 text-xs shadow-2xl backdrop-blur-xl"
            style={{ backgroundColor: hex8ToCss(palette.cardBg) }}
          >
            <div className="mb-2 flex items-center justify-between">
              <strong className="text-xs">{isZh ? "导演叙事大纲 (Pitch 2.0)" : "Director Storyline"}</strong>
              <button
                type="button"
                onClick={() => updatePlan(null)}
                title={isZh ? "重置为默认分支顺序" : "Reset to map branch order"}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] opacity-75 hover:opacity-100"
              >
                <RotateCcw className="h-3 w-3" /> {isZh ? "重置" : "Reset"}
              </button>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto pr-1">
              {activePlan.map((cfg, idx) => {
                const topic = topicMap.get(cfg.topicId);
                const label = cfg.customTitle || (topic ? richTextToPlainText(topic.title) : cfg.topicId);
                return (
                  <div
                    key={cfg.id}
                    className={`flex items-center justify-between gap-1 rounded-lg border border-current/10 px-2 py-1.5 ${cfg.hidden ? "opacity-45" : ""}`}
                  >
                    <span className="truncate font-medium">{idx + 1}. {label}</span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button type="button" onClick={() => movePlanSlide(idx, -1)} disabled={idx === 0} aria-label="Move up" className="rounded p-1 hover:bg-black/10 disabled:opacity-30"><ArrowUp className="h-3 w-3" /></button>
                      <button type="button" onClick={() => movePlanSlide(idx, 1)} disabled={idx === activePlan.length - 1} aria-label="Move down" className="rounded p-1 hover:bg-black/10 disabled:opacity-30"><ArrowDown className="h-3 w-3" /></button>
                      <button type="button" onClick={() => toggleDeepPlanSlide(idx)} title={isZh ? "展开深层子节点" : "Include deep children"} className={`rounded p-1 hover:bg-black/10 ${cfg.includeDeepChildren ? "text-emerald-500" : "opacity-60"}`}><Layers className="h-3 w-3" /></button>
                      <button type="button" onClick={() => toggleHidePlanSlide(idx)} title={cfg.hidden ? (isZh ? "显示此页" : "Show slide") : (isZh ? "隐藏此页" : "Hide slide")} className="rounded p-1 hover:bg-black/10">
                        {cfg.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>
        )}
        <div
          key={slide.id}
          className="mindmap-pitch-slide mx-auto my-auto w-full max-w-5xl"
        >
            {slide.layout === "cover" && (
              <div className="mx-auto max-w-3xl text-center">
                <div
                  className="mx-auto mb-6 h-1.5 w-20 rounded-full"
                  style={{ backgroundColor: accentCss }}
                />
                <h1 className="text-5xl font-extrabold tracking-tight">{slide.title}</h1>
                {slide.subtitle && (
                  <p className="mt-4 text-lg opacity-65">{slide.subtitle}</p>
                )}
                {slide.bullets.length > 0 && (
                  <div className="mt-10 flex flex-wrap items-center justify-center gap-2.5">
                    {slide.bullets.map((b, i) => {
                      const c = hex8ToCss(palette.branches[i % palette.branches.length]);
                      return (
                        <span
                          key={b.id}
                          className="flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-medium shadow-2xs"
                          style={{
                            backgroundColor: hex8ToCss(palette.cardBg),
                            borderColor: c,
                          }}
                        >
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: c }} />
                          {b.text}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {slide.layout === "toc-grid" && (
              <div>
                <h2 className="mb-8 text-3xl font-bold">{slide.title}</h2>
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {slide.bullets.map((b, i) => {
                    const branchIndex = (slide.tocStartIndex ?? 0) + i;
                    const bColor = hex8ToCss(palette.branches[branchIndex % palette.branches.length]);
                    return (
                      <div
                        key={b.id}
                        className="rounded-2xl border p-5 shadow-xs"
                        style={{
                          backgroundColor: hex8ToCss(palette.cardBg),
                          borderColor: bColor,
                        }}
                      >
                        <div className="mb-2 text-lg font-bold" style={{ color: bColor }}>
                          {String(branchIndex + 1).padStart(2, "0")}. {b.text}
                        </div>
                        <ul className="space-y-1 text-sm opacity-75">
                          {b.subItems.map((sub, si) => (
                            <li key={si}>• {sub}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {(slide.layout === "bullet-list" || slide.layout === "split-media") && (
              <div>
                <div className="mb-8 flex items-center gap-3">
                  <span className="h-9 w-2 rounded-full" style={{ backgroundColor: accentCss }} />
                  <div>
                    <h2 className="text-3xl font-bold">{slide.title}</h2>
                    {slide.subtitle && <p className="text-sm opacity-65">{slide.subtitle}</p>}
                  </div>
                </div>

                <div className={slide.layout === "split-media" ? "grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-8" : ""}>
                  <ul className="space-y-4">
                    {slide.bullets.map((b, i) => {
                      const visible = i < revealStep;
                      return (
                        <li
                          key={b.id}
                          className="transition-opacity duration-300"
                          style={{ opacity: visible ? 1 : 0.16 }}
                        >
                          <div className="flex items-start gap-3 text-xl font-semibold">
                            <span
                              className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: accentCss }}
                            />
                            <span>{b.text}</span>
                          </div>
                          {b.subItems.length > 0 && (
                            <ul className="mt-1.5 ml-6 space-y-1 text-base opacity-75">
                              {b.subItems.map((sub, si) => (
                                <li key={si}>– {sub}</li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>

                  {slide.layout === "split-media" && (
                    <div
                      className="flex flex-col justify-center rounded-2xl border p-6"
                      style={{
                        backgroundColor: hex8ToCss(palette.cardBg),
                        borderColor: hex8ToCss(palette.cardBorder),
                      }}
                    >
                      {slide.imageDataUrl ? (
                        <img
                          src={slide.imageDataUrl}
                          alt=""
                          className="max-h-72 w-full rounded-lg object-contain"
                        />
                      ) : (
                        <div className="whitespace-pre-wrap text-sm leading-relaxed opacity-85">
                          {slide.note}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
        </div>
      </div>

      {/* Bottom Controls */}
      <div className="fixed bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-full border border-current/15 bg-black/10 px-4 py-1.5 text-xs backdrop-blur">
        <button
          type="button"
          disabled={slideIdx === 0}
          onClick={() => {
            setSlideIdx((i) => Math.max(0, i - 1));
            setRevealStep(99);
          }}
          className="rounded-full p-1 hover:bg-black/10 disabled:opacity-30"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span>{t.pitch.stepHint}</span>
        <button
          type="button"
          disabled={slideIdx >= slides.length - 1}
          onClick={() => {
            setSlideIdx((i) => Math.min(slides.length - 1, i + 1));
            setRevealStep(1);
          }}
          className="rounded-full p-1 hover:bg-black/10 disabled:opacity-30"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* Speaker Notes Drawer */}
      {notesOpen && (
        <div
          className="fixed bottom-16 right-6 z-50 w-80 rounded-2xl border p-4 text-xs shadow-2xl"
          style={{
            backgroundColor: hex8ToCss(palette.cardBg),
            borderColor: hex8ToCss(palette.cardBorder),
            color: hex8ToCss(palette.textPrimary),
          }}
        >
          <div className="mb-2 font-bold">{t.pitch.speakerNotesTitle}</div>
          <div className="max-h-52 overflow-y-auto whitespace-pre-wrap leading-relaxed opacity-80">
            {slide.note || t.pitch.noNotes}
          </div>
        </div>
      )}
    </div>
  );
};
