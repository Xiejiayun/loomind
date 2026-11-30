import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  GitBranch,
  GitFork,
  Layers,
  Network,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Waypoints,
} from "lucide-react";
import { useI18n } from "./i18n.js";
import { LoomindMark } from "./ui.js";
import { usePageVisible, usePauseAnimations, usePlaybackTime, useReducedMotion } from "./showcase-playback.js";

type SceneId = "weave" | "dialogue" | "morph";
type PillarKey = "lt" | "lb" | "rt" | "rb";
type MorphLayoutId = "mindmap" | "logic" | "timeline" | "fishbone";

const SCENE_ORDER: SceneId[] = ["weave", "dialogue", "morph"];
const SCENE_DURATIONS: Record<SceneId, number> = {
  weave: 9200,
  dialogue: 8800,
  morph: 10200,
};

const COMPACT_SHOWCASE_QUERY = "(max-width: 720px)";

function useCompactShowcase() {
  const [compact, setCompact] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(COMPACT_SHOWCASE_QUERY).matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia(COMPACT_SHOWCASE_QUERY);
    const update = () => setCompact(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return compact;
}

export function LandingShowcase() {
  const { t } = useI18n();
  const compact = useCompactShowcase();
  const reducedMotion = useReducedMotion();
  const visible = usePageVisible();
  const root = useRef<HTMLElement>(null);
  const [activeScene, setActiveScene] = useState<SceneId>("weave");
  const [isPlaying, setIsPlaying] = useState(() => !reducedMotion);
  const [hasStarted, setHasStarted] = useState(() => !reducedMotion);
  const [cycleKey, setCycleKey] = useState(0);

  const sc = t.landing.showcase;
  const activeTab = sc.tabs.find((tab) => tab.id === activeScene) ?? sc.tabs[0];
  const duration = SCENE_DURATIONS[activeScene];
  const sceneKey = `${activeScene}-${cycleKey}-${sc.weave.prompt}`;
  const staticPreview = reducedMotion && !hasStarted;
  const playing = isPlaying && visible && !staticPreview;
  const charStep = Math.max(22, Math.min(40, Math.floor(1550 / Math.max(1, sc.weave.prompt.length))));
  const milestones = useMemo(() => [...new Set([
    ...(activeScene === "weave" ? [1950, 2500, 3800, ...Array.from({ length: sc.weave.prompt.length }, (_, i) => (i + 1) * charStep)]
      : activeScene === "dialogue" ? [850, 1800, 3000, 4200, 5350] : [2500, 5000, 7500, 10000]),
    duration,
  ])].filter((time) => time <= duration).sort((a, b) => a - b), [activeScene, charStep, duration, sc.weave.prompt.length]);
  const elapsed = usePlaybackTime(sceneKey, milestones, playing);
  const sceneTime = staticPreview ? duration - 1 : elapsed;
  usePauseAnimations(root, playing, sceneKey);

  useEffect(() => {
    if (reducedMotion) { setIsPlaying(false); setHasStarted(false); }
  }, [reducedMotion]);

  useEffect(() => {
    if (!playing || elapsed < duration) return;
    const idx = SCENE_ORDER.indexOf(activeScene);
    setActiveScene(SCENE_ORDER[(idx + 1) % SCENE_ORDER.length]);
    setCycleKey((k) => k + 1);
  }, [activeScene, playing, duration, elapsed]);

  const selectScene = (id: SceneId) => {
    setActiveScene(id);
    setCycleKey((k) => k + 1);
  };

  const replayScene = () => {
    setHasStarted(true);
    setCycleKey((k) => k + 1);
  };

  const pauseAutoAdvance = () => {
    setIsPlaying(false);
  };

  return (
    <section ref={root} className={`lm-showcase lm-preview-wide ${playing ? "" : "is-paused"}`}
      data-scene={activeScene} data-playing={playing} data-scene-time={sceneTime}
      data-reduced-motion={reducedMotion} aria-label={sc.ariaLabel}>
      <div className="lm-showcase-bar">
        <div className="lm-showcase-bar-left">
          <LoomindMark size={17} />
          <strong className="lm-showcase-doc">{activeTab.docTitle}</strong>
          <span className="lm-showcase-live">
            <span className="lm-live-dot" />
            {sc.liveBadge}
          </span>
        </div>

        <div className="lm-showcase-tabs" role="tablist" aria-label={sc.tablistAria}>
          {sc.tabs.map((tab) => {
            const isSelected = tab.id === activeScene;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`lm-showcase-tab ${isSelected ? "is-active" : ""}`}
                onClick={() => selectScene(tab.id as SceneId)}
              >
                <span className="lm-showcase-tab-num">{tab.num}</span>
                <span>{tab.label}</span>
                {isSelected && !staticPreview && (
                  <span
                    key={sceneKey}
                    className="lm-showcase-tab-progress"
                    style={{ animationDuration: `${duration}ms` }}
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="lm-showcase-controls">
          <button
            type="button"
            className="lm-showcase-ctrl-btn"
            onClick={() => {
              if (!isPlaying && !hasStarted) { setHasStarted(true); setCycleKey((k) => k + 1); }
              setIsPlaying((p) => !p);
            }}
            aria-label={isPlaying ? sc.pauseLabel : sc.playLabel}
            title={isPlaying ? sc.pauseLabel : sc.playLabel}
          >
            {isPlaying ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <button
            type="button"
            className="lm-showcase-ctrl-btn"
            onClick={replayScene}
            aria-label={sc.replayLabel}
            title={sc.replayLabel}
          >
            <RotateCcw size={12} />
          </button>
        </div>
      </div>

      <div className="lm-showcase-stage">
        <div className="lm-showcase-spotlight" aria-hidden="true" />
        {activeScene === "weave" && (
          <IdeasToMapScene
            key={sceneKey}
            compact={compact}
            elapsed={sceneTime}
            charStep={charStep}
            onUserInteract={pauseAutoAdvance}
          />
        )}
        {activeScene === "dialogue" && (
          <DialogueStreamScene
            key={sceneKey}
            compact={compact}
            elapsed={sceneTime}
            onUserInteract={pauseAutoAdvance}
          />
        )}
        {activeScene === "morph" && (
          <StructureMorphScene
            key={sceneKey}
            compact={compact}
            elapsed={sceneTime}
            onUserInteract={pauseAutoAdvance}
          />
        )}
      </div>
    </section>
  );
}

/* ============================================================================
   SCENE 1: Scattered Ideas → Woven Mind Map (零散思绪 → 静谧秩序)
   ============================================================================ */

const WEAVE_W = 1040;
const WEAVE_H = 440;
const WEAVE_ROOT = { x: 520, y: 198 };

const WEAVE_PILLARS: Record<PillarKey, { x: number; y: number; side: "left" | "right" }> = {
  lt: { x: 324, y: 114, side: "left" },
  lb: { x: 324, y: 286, side: "left" },
  rt: { x: 716, y: 114, side: "right" },
  rb: { x: 716, y: 286, side: "right" },
};

const WEAVE_IDEA_COORDS: Record<
  string,
  { sx: number; sy: number; rot: number; wx: number; wy: number; driftClass: string }
> = {
  i1: { sx: 152, sy: 88, rot: -4.5, wx: 126, wy: 76, driftClass: "lm-drift-a" },
  i2: { sx: 382, sy: 64, rot: 3.1, wx: 126, wy: 152, driftClass: "lm-drift-b" },
  i3: { sx: 214, sy: 318, rot: 3.8, wx: 126, wy: 248, driftClass: "lm-drift-c" },
  i4: { sx: 416, sy: 334, rot: -2.7, wx: 126, wy: 324, driftClass: "lm-drift-a" },
  i5: { sx: 658, sy: 66, rot: -3.4, wx: 914, wy: 76, driftClass: "lm-drift-b" },
  i6: { sx: 868, sy: 126, rot: 4.1, wx: 914, wy: 152, driftClass: "lm-drift-c" },
  i7: { sx: 636, sy: 336, rot: 2.6, wx: 914, wy: 248, driftClass: "lm-drift-a" },
  i8: { sx: 852, sy: 310, rot: -4.0, wx: 914, wy: 324, driftClass: "lm-drift-b" },
};

function hBezier(x1: number, y1: number, x2: number, y2: number) {
  const dx = (x2 - x1) * 0.48;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function IdeasToMapScene({
  compact,
  elapsed,
  charStep,
  onUserInteract,
}: {
  compact: boolean;
  elapsed: number;
  charStep: number;
  onUserInteract: () => void;
}) {
  const { t } = useI18n();
  const data = t.landing.showcase.weave;
  // phase: 0 = scattered + typing, 1 = submit + center crystallize, 2 = weaving threads + flying ideas, 3 = woven calm + pulses
  const phase = elapsed >= 3800 ? 3 : elapsed >= 2500 ? 2 : elapsed >= 1950 ? 1 : 0;
  const typedLen = Math.min(data.prompt.length, Math.floor(elapsed / charStep));
  const [hoveredPillar, setHoveredPillar] = useState<PillarKey | null>(null);
  const [hoveredIdea, setHoveredIdea] = useState<string | null>(null);

  const activePillar: PillarKey | null =
    hoveredPillar ??
    (hoveredIdea ? ((data.ideas.find((i) => i.id === hoveredIdea)?.pillar as PillarKey) ?? null) : null);

  const isWoven = phase >= 2;

  if (compact) {
    const pillarOrder: PillarKey[] = ["lt", "rt", "lb", "rb"];
    return (
      <div className="lm-scene lm-m-scene lm-m-weave">
        {!isWoven ? (
          <div className="lm-m-scattered">
            <div className={`lm-m-root-pill ${phase >= 1 ? "is-active" : ""}`}>
              <Sparkles size={12} />
              <span>{data.root}</span>
            </div>
            <div className="lm-m-idea-cloud">
              {data.ideas.map((idea) => {
                const c = WEAVE_IDEA_COORDS[idea.id];
                return (
                  <span
                    key={idea.id}
                    className={`lm-m-idea-chip ${c.driftClass}`}
                    style={{ transform: `rotate(${c.rot * 0.45}deg)` }}
                  >
                    <span className="lm-m-idea-tag">{idea.tag}</span>
                    <span>{idea.text}</span>
                  </span>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="lm-m-woven is-entered">
            <div className="lm-m-root-wrap">
              <div className="lm-m-root-pill is-active">
                <Sparkles size={12} />
                <span>{data.root}</span>
              </div>
              <span className="lm-m-stem" aria-hidden="true" />
            </div>
            <div className="lm-m-pillar-grid">
              {pillarOrder.map((key, idx) => {
                const isHighlighted = activePillar === key;
                const isDimmed = activePillar !== null && activePillar !== key;
                const leaves = data.ideas.filter((item) => item.pillar === key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={`lm-m-pillar-card ${isHighlighted ? "is-highlighted" : ""} ${isDimmed ? "is-dimmed" : ""}`}
                    style={{ animationDelay: `${idx * 65}ms` }}
                    onClick={() => {
                      onUserInteract();
                      setHoveredPillar((cur) => (cur === key ? null : key));
                    }}
                  >
                    <div className="lm-m-pillar-head">
                      <span className="lm-sc-dot" aria-hidden="true" />
                      <span>{data.pillars[key]}</span>
                    </div>
                    <div className="lm-m-pillar-leaves">
                      {leaves.map((leaf) => (
                        <span key={leaf.id} className="lm-m-leaf-chip">{leaf.text}</span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="lm-m-weave-footer">
          {phase < 2 ? (
            <div className="lm-weave-cmdbar">
              <Sparkles size={13} className="lm-weave-cmd-icon" />
              <span className="lm-weave-typed">
                {data.prompt.slice(0, typedLen)}
                {phase === 0 && <span className="lm-caret" aria-hidden="true" />}
              </span>
              <span className={`lm-weave-enter ${phase === 1 ? "is-pressed" : ""}`}>
                {data.promptAction}
              </span>
            </div>
          ) : (
            <div className="lm-weave-status">
              {phase === 2 ? (
                <>
                  <span className="lm-weave-spinner" aria-hidden="true" />
                  <span>{data.statusWeaving}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={13} className="lm-status-ok-icon" />
                  <span>{data.statusWoven}</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="lm-scene lm-scene-weave">
      <div className="lm-stage-aspect">
        <svg
          className="lm-scene-svg"
          viewBox={`0 0 ${WEAVE_W} ${WEAVE_H}`}
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          {/* Subtle central target ring while scattered */}
          <circle
            cx={WEAVE_ROOT.x}
            cy={WEAVE_ROOT.y}
            r={34}
            className={`lm-loom-target-ring ${phase === 0 ? "is-visible" : ""}`}
          />

          {/* Loom crystallization ripples */}
          {phase >= 1 && (
            <>
              <circle cx={WEAVE_ROOT.x} cy={WEAVE_ROOT.y} r={30} className="lm-loom-ripple" />
              <circle cx={WEAVE_ROOT.x} cy={WEAVE_ROOT.y} r={30} className="lm-loom-ripple lm-loom-ripple-2" />
            </>
          )}

          {/* Root -> Pillar curves */}
          {(Object.keys(WEAVE_PILLARS) as PillarKey[]).map((key, idx) => {
            const p = WEAVE_PILLARS[key];
            const d = hBezier(WEAVE_ROOT.x, WEAVE_ROOT.y, p.x, p.y);
            const isHighlighted = activePillar === key;
            const isDimmed = activePillar !== null && activePillar !== key;
            return (
              <g key={key}>
                <path
                  d={d}
                  pathLength={1}
                  className={`lm-thread-path ${isWoven ? "is-drawn" : ""} ${isHighlighted ? "is-highlighted" : ""} ${isDimmed ? "is-dimmed" : ""}`}
                  style={{ transitionDelay: `${idx * 75}ms` }}
                />
                {phase >= 3 && !isDimmed && (
                  <path
                    d={d}
                    pathLength={1}
                    className={`lm-beam-path ${isHighlighted ? "is-fast" : ""}`}
                    style={{ animationDelay: `${idx * 0.55}s` }}
                  />
                )}
              </g>
            );
          })}

          {/* Pillar -> Leaf idea curves */}
          {data.ideas.map((idea, idx) => {
            const pKey = idea.pillar as PillarKey;
            const p = WEAVE_PILLARS[pKey];
            const c = WEAVE_IDEA_COORDS[idea.id];
            const d = hBezier(p.x, p.y, c.wx, c.wy);
            const isHighlighted = hoveredIdea === idea.id || (hoveredPillar === pKey && !hoveredIdea);
            const isDimmed = activePillar !== null && !isHighlighted;
            return (
              <g key={idea.id}>
                <path
                  d={d}
                  pathLength={1}
                  className={`lm-thread-path lm-thread-sub ${isWoven ? "is-drawn" : ""} ${isHighlighted ? "is-highlighted" : ""} ${isDimmed ? "is-dimmed" : ""}`}
                  style={{ transitionDelay: `${260 + idx * 55}ms` }}
                />
                {phase >= 3 && isHighlighted && (
                  <path d={d} pathLength={1} className="lm-beam-path is-fast" />
                )}
              </g>
            );
          })}
        </svg>

        {/* Central Root Node */}
        <div
          className={`lm-sc-node lm-sc-root ${phase >= 1 ? "is-visible" : ""}`}
          style={{
            left: `${(WEAVE_ROOT.x / WEAVE_W) * 100}%`,
            top: `${(WEAVE_ROOT.y / WEAVE_H) * 100}%`,
          }}
        >
          <Sparkles size={13} className="lm-sc-root-icon" />
          <span>{data.root}</span>
        </div>

        {/* 4 Pillar Nodes */}
        {(Object.keys(WEAVE_PILLARS) as PillarKey[]).map((key, idx) => {
          const p = WEAVE_PILLARS[key];
          const isHighlighted = activePillar === key;
          const isDimmed = activePillar !== null && activePillar !== key;
          return (
            <button
              key={key}
              type="button"
              className={`lm-sc-node lm-sc-pillar ${isWoven ? "is-visible" : ""} ${isHighlighted ? "is-highlighted" : ""} ${isDimmed ? "is-dimmed" : ""}`}
              style={{
                left: `${(p.x / WEAVE_W) * 100}%`,
                top: `${(p.y / WEAVE_H) * 100}%`,
                transitionDelay: isWoven && !activePillar ? `${120 + idx * 70}ms` : "0ms",
              }}
              onMouseEnter={() => setHoveredPillar(key)}
              onMouseLeave={() => setHoveredPillar(null)}
              onClick={() => {
                onUserInteract();
                setHoveredPillar((cur) => (cur === key ? null : key));
              }}
            >
              <span className="lm-sc-dot" aria-hidden="true" />
              <span>{data.pillars[key]}</span>
            </button>
          );
        })}

        {/* 8 Idea Fragments that physically glide from scattered chaos into woven leaf slots */}
        {data.ideas.map((idea, idx) => {
          const c = WEAVE_IDEA_COORDS[idea.id];
          const pKey = idea.pillar as PillarKey;
          const x = isWoven ? c.wx : c.sx;
          const y = isWoven ? c.wy : c.sy;
          const rot = isWoven ? 0 : c.rot;
          const isHighlighted = hoveredIdea === idea.id || (hoveredPillar === pKey && !hoveredIdea);
          const isDimmed = activePillar !== null && !isHighlighted;
          return (
            <button
              key={idea.id}
              type="button"
              className={`lm-sc-idea ${isWoven ? "is-woven" : `is-scattered ${c.driftClass}`} ${isHighlighted ? "is-highlighted" : ""} ${isDimmed ? "is-dimmed" : ""}`}
              style={{
                left: `${(x / WEAVE_W) * 100}%`,
                top: `${(y / WEAVE_H) * 100}%`,
                transform: `translate(-50%, -50%) rotate(${rot}deg)`,
                transitionDelay: isWoven && !activePillar ? `${idx * 45}ms` : "0ms",
              }}
              onMouseEnter={() => setHoveredIdea(idea.id)}
              onMouseLeave={() => setHoveredIdea(null)}
              onClick={() => {
                onUserInteract();
                setHoveredIdea((cur) => (cur === idea.id ? null : idea.id));
              }}
            >
              {!isWoven && <span className="lm-sc-idea-tag">{idea.tag}</span>}
              <span className="lm-sc-idea-text">{idea.text}</span>
            </button>
          );
        })}
      </div>

      {/* Bottom Floating Command Bar -> Quiet Status Whisper */}
      <div className={`lm-weave-dock ${phase >= 2 ? "is-compact" : ""}`}>
        {phase < 2 ? (
          <div className="lm-weave-cmdbar">
            <Sparkles size={13} className="lm-weave-cmd-icon" />
            <span className="lm-weave-typed">
              {data.prompt.slice(0, typedLen)}
              {phase === 0 && <span className="lm-caret" aria-hidden="true" />}
            </span>
            <span className={`lm-weave-enter ${phase === 1 ? "is-pressed" : ""}`}>
              {data.promptAction}
            </span>
          </div>
        ) : (
          <div className="lm-weave-status">
            {phase === 2 ? (
              <>
                <span className="lm-weave-spinner" aria-hidden="true" />
                <span>{data.statusWeaving}</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={13} className="lm-status-ok-icon" />
                <span>{data.statusWoven}</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
   SCENE 2: Dialogue-to-Canvas Streaming (左侧安静对话，右侧脉络长成)
   ============================================================================ */

const DLG_W = 720;
const DLG_H = 400;
const DLG_ROOT = { x: 112, y: 200 };
const DLG_BRANCH_Y = [82, 200, 318];
const DLG_LEAF_OFFSETS = [-30, 30];

function DialogueStreamScene({
  compact,
  elapsed,
  onUserInteract,
}: {
  compact: boolean;
  elapsed: number;
  onUserInteract: () => void;
}) {
  const { t } = useI18n();
  const data = t.landing.showcase.dialogue;
  // step 0: user prompt, 1: root + thinking, 2: branch 1 + ai text, 3: branch 2, 4: branch 3, 5: mutation card + inline task check
  const step = [850, 1800, 3000, 4200, 5350].filter((time) => elapsed >= time).length;
  const [selectedBranch, setSelectedBranch] = useState<number | null>(null);

  const activeBranchIdx = selectedBranch ?? (step >= 5 ? 1 : null);
  const activeBranch = activeBranchIdx !== null ? data.branches[activeBranchIdx] : null;

  if (compact) {
    return (
      <div className="lm-scene lm-m-scene lm-m-dialogue">
        <div className="lm-m-dlg-chat">
          <div className="lm-dlg-head">
            <Sparkles size={12} />
            <span>{data.chatHeader}</span>
          </div>
          <div className="lm-m-dlg-msgs">
            <div className="lm-dlg-user is-entered">{data.userMsg}</div>
            {step === 1 && (
              <div className="lm-dlg-thinking">
                <span className="lm-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
                <span>{data.aiThinking}</span>
              </div>
            )}
            {step >= 2 && (
              <div className="lm-dlg-ai is-entered">
                <p>{data.aiReply}</p>
                {step >= 5 && (
                  <div className="lm-dlg-mutation is-entered">
                    <CheckCircle2 size={12} className="lm-status-ok-icon" />
                    <span>{data.mutationText}</span>
                  </div>
                )}
              </div>
            )}
            {selectedBranch !== null && activeBranch && (
              <div className="lm-dlg-node-card is-entered">
                <strong>@ {activeBranch.title}</strong>
                <p>{activeBranch.note}</p>
              </div>
            )}
          </div>
        </div>

        <div className="lm-m-dlg-tree">
          <div className={`lm-m-root-pill ${step >= 1 ? "is-active" : ""}`}>
            <span>{data.root}</span>
          </div>
          <div className="lm-m-dlg-branches">
            {data.branches.map((branch, bIdx) => {
              const visible = step >= bIdx + 2;
              const isFocused = activeBranchIdx === bIdx;
              if (!visible) return null;
              return (
                <button
                  key={branch.id}
                  type="button"
                  className={`lm-m-dlg-branch is-entered ${isFocused ? "is-highlighted" : ""}`}
                  onClick={() => {
                    onUserInteract();
                    setSelectedBranch((cur) => (cur === bIdx ? null : bIdx));
                  }}
                >
                  <div className="lm-m-dlg-branch-head">
                    <span className="lm-sc-dot" aria-hidden="true" />
                    <span className="lm-m-dlg-branch-title">{branch.title}</span>
                    {step >= 5 && bIdx === 1 && (
                      <span className="lm-m-inline-badge">
                        <Sparkles size={10} />
                        {data.inlineCmd}
                      </span>
                    )}
                  </div>
                  <div className="lm-m-dlg-leaves">
                    {branch.leaves.map((leaf, lIdx) => {
                      const showChecked = step >= 5 && bIdx === 1 && lIdx === 0;
                      return (
                        <span key={leaf} className={`lm-m-dlg-leaf ${showChecked ? "is-checked" : ""}`}>
                          <span className={`lm-leaf-check ${showChecked ? "is-done" : ""}`} aria-hidden="true">
                            {showChecked && <Check size={9} strokeWidth={2.75} />}
                          </span>
                          <span>{leaf}</span>
                        </span>
                      );
                    })}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="lm-scene lm-scene-dialogue">
      <aside className="lm-dlg-pane">
        <div className="lm-dlg-head">
          <Sparkles size={12} />
          <span>{data.chatHeader}</span>
        </div>

        <div className="lm-dlg-msgs">
          <div className="lm-dlg-user is-entered">{data.userMsg}</div>

          {step === 1 && (
            <div className="lm-dlg-thinking">
              <span className="lm-thinking-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>{data.aiThinking}</span>
            </div>
          )}

          {step >= 2 && (
            <div className="lm-dlg-ai is-entered">
              <p>{data.aiReply}</p>
              {step >= 5 && (
                <div className="lm-dlg-mutation is-entered">
                  <CheckCircle2 size={12} className="lm-status-ok-icon" />
                  <span>{data.mutationText}</span>
                  <kbd>{data.undoKey}</kbd>
                </div>
              )}
            </div>
          )}

          {selectedBranch !== null && activeBranch && (
            <div className="lm-dlg-node-card is-entered">
              <strong>@ {activeBranch.title}</strong>
              <p>{activeBranch.note}</p>
            </div>
          )}
        </div>

        <div className="lm-dlg-input">
          <span>{data.promptHint}</span>
        </div>
      </aside>

      <div className="lm-dlg-canvas">
        <div className="lm-dlg-aspect">
          <svg
            className="lm-scene-svg"
            viewBox={`0 0 ${DLG_W} ${DLG_H}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
          >
            {step >= 1 && (
              <circle cx={DLG_ROOT.x} cy={DLG_ROOT.y} r={28} className="lm-loom-ripple" />
            )}

            {data.branches.map((branch, bIdx) => {
              const visible = step >= bIdx + 2;
              const by = DLG_BRANCH_Y[bIdx];
              const rootToBranch = hBezier(DLG_ROOT.x, DLG_ROOT.y, 338, by);
              const isFocused = activeBranchIdx === bIdx;

              return (
                <g key={branch.id}>
                  <path
                    d={rootToBranch}
                    pathLength={1}
                    className={`lm-thread-path ${visible ? "is-drawn" : ""} ${isFocused ? "is-highlighted" : ""}`}
                  />
                  {visible && isFocused && (
                    <path d={rootToBranch} pathLength={1} className="lm-beam-path is-fast" />
                  )}

                  {branch.leaves.map((leaf, lIdx) => {
                    const ly = by + DLG_LEAF_OFFSETS[lIdx];
                    const branchToLeaf = hBezier(338, by, 566, ly);
                    return (
                      <path
                        key={leaf}
                        d={branchToLeaf}
                        pathLength={1}
                        className={`lm-thread-path lm-thread-sub ${visible ? "is-drawn" : ""} ${isFocused ? "is-highlighted" : ""}`}
                        style={{ transitionDelay: `${220 + lIdx * 120}ms` }}
                      />
                    );
                  })}
                </g>
              );
            })}
          </svg>

          {/* Root */}
          <div
            className={`lm-sc-node lm-sc-root ${step >= 1 ? "is-visible" : ""}`}
            style={{
              left: `${(DLG_ROOT.x / DLG_W) * 100}%`,
              top: `${(DLG_ROOT.y / DLG_H) * 100}%`,
            }}
          >
            <span>{data.root}</span>
          </div>

          {/* 3 Branches + 6 Leaves */}
          {data.branches.map((branch, bIdx) => {
            const visible = step >= bIdx + 2;
            const by = DLG_BRANCH_Y[bIdx];
            const isFocused = activeBranchIdx === bIdx;

            return (
              <div key={branch.id} className="lm-dlg-branch-group">
                <button
                  type="button"
                  className={`lm-sc-node lm-sc-pillar ${visible ? "is-visible" : ""} ${isFocused ? "is-highlighted lm-has-focus-ring" : ""}`}
                  style={{
                    left: `${(338 / DLG_W) * 100}%`,
                    top: `${(by / DLG_H) * 100}%`,
                  }}
                  onClick={() => {
                    onUserInteract();
                    setSelectedBranch((cur) => (cur === bIdx ? null : bIdx));
                  }}
                >
                  <span className="lm-sc-dot" aria-hidden="true" />
                  <span>{branch.title}</span>
                  {step >= 5 && bIdx === 1 && (
                    <span className="lm-inline-ai-pill">
                      <Sparkles size={10} />
                      {data.inlineCmd}
                    </span>
                  )}
                </button>

                {branch.leaves.map((leaf, lIdx) => {
                  const ly = by + DLG_LEAF_OFFSETS[lIdx];
                  const showChecked = step >= 5 && bIdx === 1 && lIdx === 0;
                  return (
                    <div
                      key={leaf}
                      className={`lm-sc-leaf ${visible ? "is-visible" : ""} ${showChecked ? "is-checked" : ""}`}
                      style={{
                        left: `${(566 / DLG_W) * 100}%`,
                        top: `${(ly / DLG_H) * 100}%`,
                        transitionDelay: `${260 + lIdx * 130}ms`,
                      }}
                    >
                      <span className={`lm-leaf-check ${showChecked ? "is-done" : ""}`} aria-hidden="true">
                        {showChecked && <Check size={9} strokeWidth={2.75} />}
                      </span>
                      <span>{leaf}</span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
   SCENE 3: Fluid Multi-Structure Morphing (一图多形 · 布局自由切换)
   ============================================================================ */

const MORPH_W = 1040;
const MORPH_H = 440;
const MORPH_ORDER: MorphLayoutId[] = ["mindmap", "logic", "timeline", "fishbone"];

interface Point {
  x: number;
  y: number;
}

interface MorphCoords {
  root: Point;
  branches: Point[];
  subs: Point[];
}

const MORPH_LAYOUTS: Record<MorphLayoutId, MorphCoords> = {
  mindmap: {
    root: { x: 520, y: 196 },
    branches: [
      { x: 324, y: 116 },
      { x: 324, y: 276 },
      { x: 716, y: 116 },
      { x: 716, y: 276 },
    ],
    subs: [
      { x: 132, y: 116 },
      { x: 132, y: 276 },
      { x: 908, y: 116 },
      { x: 908, y: 276 },
    ],
  },
  logic: {
    root: { x: 152, y: 196 },
    branches: [
      { x: 468, y: 68 },
      { x: 468, y: 154 },
      { x: 468, y: 240 },
      { x: 468, y: 326 },
    ],
    subs: [
      { x: 794, y: 68 },
      { x: 794, y: 154 },
      { x: 794, y: 240 },
      { x: 794, y: 326 },
    ],
  },
  timeline: {
    root: { x: 122, y: 196 },
    branches: [
      { x: 322, y: 126 },
      { x: 508, y: 266 },
      { x: 694, y: 126 },
      { x: 880, y: 266 },
    ],
    subs: [
      { x: 322, y: 60 },
      { x: 508, y: 332 },
      { x: 694, y: 60 },
      { x: 880, y: 332 },
    ],
  },
  fishbone: {
    root: { x: 886, y: 196 },
    branches: [
      { x: 320, y: 82 },
      { x: 320, y: 310 },
      { x: 608, y: 82 },
      { x: 608, y: 310 },
    ],
    subs: [
      { x: 174, y: 134 },
      { x: 174, y: 258 },
      { x: 462, y: 134 },
      { x: 462, y: 258 },
    ],
  },
};

function elbowPath(x1: number, y1: number, x2: number, y2: number) {
  const mid = x1 + (x2 - x1) * 0.48;
  const r = Math.min(12, Math.abs(y2 - y1) / 2);
  if (Math.abs(y2 - y1) < 2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const dir = y2 > y1 ? 1 : -1;
  return `M ${x1} ${y1} H ${mid - r} Q ${mid} ${y1} ${mid} ${y1 + dir * r} V ${y2 - dir * r} Q ${mid} ${y2} ${mid + r} ${y2} H ${x2}`;
}

function MorphConnectors({ layout }: { layout: MorphLayoutId }) {
  const c = MORPH_LAYOUTS[layout];

  if (layout === "mindmap") {
    return (
      <g key="mindmap" className="lm-morph-edges">
        {c.branches.map((b, i) => {
          const s = c.subs[i];
          const p1 = hBezier(c.root.x, c.root.y, b.x, b.y);
          const p2 = `M ${b.x} ${b.y} L ${s.x} ${s.y}`;
          return (
            <g key={i}>
              <path d={p1} pathLength={1} className="lm-thread-path lm-morph-draw" style={{ animationDelay: `${80 + i * 50}ms` }} />
              <path d={p1} pathLength={1} className="lm-beam-path" style={{ animationDelay: `${i * 0.5}s` }} />
              <path d={p2} pathLength={1} className="lm-thread-path lm-thread-sub lm-morph-draw" style={{ animationDelay: `${220 + i * 50}ms` }} />
            </g>
          );
        })}
      </g>
    );
  }

  if (layout === "logic") {
    return (
      <g key="logic" className="lm-morph-edges">
        {c.branches.map((b, i) => {
          const s = c.subs[i];
          const p1 = elbowPath(c.root.x + 56, c.root.y, b.x - 52, b.y);
          const p2 = `M ${b.x + 52} ${b.y} L ${s.x - 52} ${s.y}`;
          return (
            <g key={i}>
              <path d={p1} pathLength={1} className="lm-thread-path lm-morph-draw" style={{ animationDelay: `${80 + i * 55}ms` }} />
              <path d={p1} pathLength={1} className="lm-beam-path" style={{ animationDelay: `${i * 0.45}s` }} />
              <path d={p2} pathLength={1} className="lm-thread-path lm-thread-sub lm-morph-draw" style={{ animationDelay: `${240 + i * 55}ms` }} />
            </g>
          );
        })}
      </g>
    );
  }

  if (layout === "timeline") {
    return (
      <g key="timeline" className="lm-morph-edges">
        {/* Main horizontal time axis */}
        <path d="M 186 196 L 948 196" pathLength={1} className="lm-thread-path lm-spine-path lm-morph-draw" />
        <path d="M 186 196 L 948 196" pathLength={1} className="lm-beam-path" />
        <path d="M 940 190 L 950 196 L 940 202" className="lm-spine-arrow" />
        {c.branches.map((b, i) => {
          const s = c.subs[i];
          return (
            <g key={i}>
              <path
                d={`M ${b.x} 196 L ${b.x} ${b.y}`}
                pathLength={1}
                className="lm-thread-path lm-morph-draw"
                style={{ animationDelay: `${160 + i * 70}ms` }}
              />
              <path
                d={`M ${b.x} ${b.y} L ${s.x} ${s.y}`}
                pathLength={1}
                className="lm-thread-path lm-thread-sub lm-morph-draw"
                style={{ animationDelay: `${260 + i * 70}ms` }}
              />
              <circle cx={b.x} cy={196} r={4.5} className="lm-spine-node" />
            </g>
          );
        })}
      </g>
    );
  }

  // Fishbone
  const ribs = [
    { bx: 320, by: 82, spineX: 392, twigY: 134, twigX: 353, sx: 174 },
    { bx: 320, by: 310, spineX: 392, twigY: 258, twigX: 353, sx: 174 },
    { bx: 608, by: 82, spineX: 680, twigY: 134, twigX: 641, sx: 462 },
    { bx: 608, by: 310, spineX: 680, twigY: 258, twigX: 641, sx: 462 },
  ];
  return (
    <g key="fishbone" className="lm-morph-edges">
      <path d="M 116 196 L 818 196" pathLength={1} className="lm-thread-path lm-spine-path lm-morph-draw" />
      <path d="M 116 196 L 818 196" pathLength={1} className="lm-beam-path" />
      <path d="M 102 184 L 116 196 L 102 208" className="lm-spine-arrow" />
      {ribs.map((r, i) => (
        <g key={i}>
          <path
            d={`M ${r.bx} ${r.by} L ${r.spineX} 196`}
            pathLength={1}
            className="lm-thread-path lm-morph-draw"
            style={{ animationDelay: `${140 + i * 65}ms` }}
          />
          <path
            d={`M ${r.sx + 48} ${r.twigY} L ${r.twigX} ${r.twigY}`}
            pathLength={1}
            className="lm-thread-path lm-thread-sub lm-morph-draw"
            style={{ animationDelay: `${260 + i * 65}ms` }}
          />
          <circle cx={r.spineX} cy={196} r={3.5} className="lm-spine-node" />
        </g>
      ))}
    </g>
  );
}

const LAYOUT_ICONS: Record<MorphLayoutId, typeof Network> = {
  mindmap: Network,
  logic: GitBranch,
  timeline: Waypoints,
  fishbone: GitFork,
};

function StructureMorphScene({
  compact,
  elapsed,
  onUserInteract,
}: {
  compact: boolean;
  elapsed: number;
  onUserInteract: () => void;
}) {
  const { t } = useI18n();
  const data = t.landing.showcase.morph;
  const step = Math.floor(elapsed / 2500);
  const [manual, setManual] = useState<{ layout: MorphLayoutId; step: number }>();
  const layout = MORPH_ORDER[((manual ? MORPH_ORDER.indexOf(manual.layout) + step - manual.step : step) % MORPH_ORDER.length)];
  const manualClass = manual?.step === step ? "is-manual-selection" : "";

  const coords = MORPH_LAYOUTS[layout];

  if (compact) {
    return (
      <div className={`lm-scene lm-m-scene lm-m-morph ${manualClass}`}>
        <div key={layout} className={`lm-m-morph-stage is-${layout} is-entered`}>
          <div className="lm-m-morph-root">
            <div className="lm-m-root-pill is-active">
              <Layers size={12} />
              <span>{data.root}</span>
            </div>
          </div>
          <div className="lm-m-morph-items">
            {data.branches.map((branch, idx) => (
              <div
                key={branch.id}
                className="lm-m-morph-card"
                style={{ animationDelay: `${idx * 55}ms` }}
              >
                <span className="lm-m-morph-node-dot" aria-hidden="true" />
                <div className="lm-m-morph-card-main">
                  <span className="lm-morph-tag">{branch.tag}</span>
                  <strong>{branch.title}</strong>
                </div>
                <span className="lm-m-morph-sub">{branch.sub}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="lm-m-morph-switcher" role="group" aria-label={data.hint}>
          {data.layouts.map((item) => {
            const id = item.id as MorphLayoutId;
            const Icon = LAYOUT_ICONS[id];
            const active = layout === id;
            return (
              <button
                key={id}
                type="button"
                className={`lm-morph-pill ${active ? "is-active" : ""}`}
                aria-pressed={active}
                onClick={() => {
                  onUserInteract();
                  setManual({ layout: id, step });
                }}
              >
                <Icon size={12} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className={`lm-scene lm-scene-morph ${manualClass}`}>
      <div className="lm-stage-aspect">
        <svg
          className="lm-scene-svg"
          viewBox={`0 0 ${MORPH_W} ${MORPH_H}`}
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          <MorphConnectors layout={layout} />
        </svg>

        {/* Root node gliding smoothly across all 4 layouts */}
        <div
          className="lm-sc-node lm-sc-root lm-morph-node is-visible"
          style={{
            left: `${(coords.root.x / MORPH_W) * 100}%`,
            top: `${(coords.root.y / MORPH_H) * 100}%`,
          }}
        >
          <Layers size={13} className="lm-sc-root-icon" />
          <span>{data.root}</span>
        </div>

        {/* 4 Primary Branch Nodes */}
        {data.branches.map((branch, idx) => {
          const bp = coords.branches[idx];
          const sp = coords.subs[idx];
          return (
            <div key={branch.id} className="lm-morph-pair">
              <div
                className="lm-sc-node lm-sc-pillar lm-morph-node is-visible"
                style={{
                  left: `${(bp.x / MORPH_W) * 100}%`,
                  top: `${(bp.y / MORPH_H) * 100}%`,
                }}
              >
                <span className="lm-morph-tag">{branch.tag}</span>
                <span>{branch.title}</span>
              </div>

              <div
                className="lm-sc-leaf lm-morph-node is-visible"
                style={{
                  left: `${(sp.x / MORPH_W) * 100}%`,
                  top: `${(sp.y / MORPH_H) * 100}%`,
                }}
              >
                <span>{branch.sub}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Interactive Layout Switcher Dock */}
      <div className="lm-morph-dock">
        <div className="lm-morph-pills" role="group" aria-label={data.hint}>
          {data.layouts.map((item) => {
            const id = item.id as MorphLayoutId;
            const Icon = LAYOUT_ICONS[id];
            const active = layout === id;
            return (
              <button
                key={id}
                type="button"
                className={`lm-morph-pill ${active ? "is-active" : ""}`}
                aria-pressed={active}
                onClick={() => {
                  onUserInteract();
                  setManual({ layout: id, step });
                }}
              >
                <Icon size={12} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
        <span className="lm-morph-hint">{data.hint}</span>
      </div>
    </div>
  );
}

/* ============================================================================
   FEATURE CARD MICRO-ANIMATIONS (Minimalist Monochrome Hairline Visuals)
   ============================================================================ */

export function FeatureCardVisual({ index }: { index: number }) {
  const { t } = useI18n();
  const v = t.landing.showcase.featureVisuals;
  const root = useRef<HTMLDivElement>(null);
  const visible = usePageVisible();
  usePauseAnimations(root, visible, `feature-${index}`);

  if (index === 0) {
    // 01: Quiet dialogue -> live branching mindmap
    return (
      <div ref={root} className="lm-feat-visual" aria-hidden="true">
        <svg viewBox="0 0 320 96" className="lm-feat-svg">
          {/* Mini chat bubble lines on left */}
          <rect x="14" y="18" width="94" height="60" rx="8" className="lm-fv-card" />
          <line x1="26" y1="34" x2="72" y2="34" className="lm-fv-textline lm-fv-pulse-1" />
          <line x1="26" y1="46" x2="94" y2="46" className="lm-fv-textline lm-fv-pulse-2" />
          <line x1="26" y1="58" x2="62" y2="58" className="lm-fv-textline lm-fv-pulse-3" />
          <circle cx="95" cy="64" r="3" className="lm-fv-ok-dot" />

          {/* Bridge pulse to canvas */}
          <path d="M 108 48 C 132 48, 136 48, 160 48" pathLength={1} className="lm-fv-edge" />
          <path d="M 108 48 C 132 48, 136 48, 160 48" pathLength={1} className="lm-fv-beam" />

          {/* Mini branching tree on right */}
          <path d="M 192 48 C 212 48, 214 26, 236 26" pathLength={1} className="lm-fv-edge" />
          <path d="M 192 48 C 212 48, 214 48, 236 48" pathLength={1} className="lm-fv-edge" />
          <path d="M 192 48 C 212 48, 214 70, 236 70" pathLength={1} className="lm-fv-edge" />
          <path d="M 192 48 C 212 48, 214 26, 236 26" pathLength={1} className="lm-fv-beam lm-fv-beam-d1" />
          <path d="M 192 48 C 212 48, 214 70, 236 70" pathLength={1} className="lm-fv-beam lm-fv-beam-d2" />

          <rect x="160" y="37" width="38" height="22" rx="6" className="lm-fv-node-root" />
          <rect x="236" y="17" width="66" height="18" rx="5" className="lm-fv-node lm-fv-float-1" />
          <rect x="236" y="39" width="54" height="18" rx="5" className="lm-fv-node lm-fv-float-2" />
          <rect x="236" y="61" width="62" height="18" rx="5" className="lm-fv-node lm-fv-float-3" />
        </svg>
      </div>
    );
  }

  if (index === 1) {
    // 02: Markdown outline -> clean hierarchy
    return (
      <div ref={root} className="lm-feat-visual" aria-hidden="true">
        <svg viewBox="0 0 320 96" className="lm-feat-svg">
          {/* Left: Markdown outline syntax */}
          <rect x="14" y="16" width="108" height="64" rx="8" className="lm-fv-card" />
          <text x="24" y="34" className="lm-fv-mono"># {v.outlineTitle}</text>
          <text x="32" y="51" className="lm-fv-mono-muted">- {v.outlineA}</text>
          <text x="32" y="67" className="lm-fv-mono-muted">- {v.outlineB}</text>

          {/* Flow connector */}
          <path d="M 122 48 L 158 48" pathLength={1} className="lm-fv-edge" />
          <path d="M 122 48 L 158 48" pathLength={1} className="lm-fv-beam" />
          <path d="M 153 44 L 159 48 L 153 52" className="lm-fv-arrow" />

          {/* Right: Structured diagram */}
          <path d="M 196 48 H 214 V 30 H 232" pathLength={1} className="lm-fv-edge" />
          <path d="M 196 48 H 214 V 66 H 232" pathLength={1} className="lm-fv-edge" />
          <path d="M 196 48 H 214 V 30 H 232" pathLength={1} className="lm-fv-beam lm-fv-beam-d1" />
          <rect x="160" y="37" width="44" height="22" rx="6" className="lm-fv-node-root" />
          <rect x="232" y="20" width="72" height="20" rx="5" className="lm-fv-node" />
          <rect x="232" y="56" width="72" height="20" rx="5" className="lm-fv-node" />
          <text x="268" y="33.5" textAnchor="middle" className="lm-fv-label">{v.outlineA}</text>
          <text x="268" y="69.5" textAnchor="middle" className="lm-fv-label">{v.outlineB}</text>
        </svg>
      </div>
    );
  }

  // 03: Cloud sync + live collaborator cursors
  return (
    <div ref={root} className="lm-feat-visual" aria-hidden="true">
      <svg viewBox="0 0 320 96" className="lm-feat-svg">
        {/* Mini synced workspace map */}
        <path d="M 102 48 C 128 48, 130 28, 158 28" pathLength={1} className="lm-fv-edge" />
        <path d="M 102 48 C 128 48, 130 68, 158 68" pathLength={1} className="lm-fv-edge" />
        <rect x="44" y="37" width="60" height="22" rx="6" className="lm-fv-node-root" />
        <rect x="158" y="18" width="76" height="20" rx="5" className="lm-fv-node" />
        <rect x="158" y="58" width="76" height="20" rx="5" className="lm-fv-node" />

        {/* Synced status pill top-right */}
        <rect x="248" y="14" width="58" height="20" rx="10" className="lm-fv-pill" />
        <circle cx="259" cy="24" r="3" className="lm-fv-ok-dot lm-fv-breathe" />
        <text x="267" y="27.5" className="lm-fv-label">{v.synced}</text>

        {/* Live collaborator tags drifting smoothly */}
        <g className="lm-fv-cursor-a">
          <path d="M 218 28 L 222 39 L 225 35 L 230 34 Z" className="lm-fv-pointer" />
          <rect x="228" y="34" width="30" height="15" rx="4" className="lm-fv-peer-a" />
          <text x="243" y="44.5" textAnchor="middle" className="lm-fv-peer-txt">{v.collabA}</text>
        </g>

        <g className="lm-fv-cursor-b">
          <path d="M 184 68 L 188 79 L 191 75 L 196 74 Z" className="lm-fv-pointer" />
          <rect x="194" y="74" width="30" height="15" rx="4" className="lm-fv-peer-b" />
          <text x="209" y="84.5" textAnchor="middle" className="lm-fv-peer-txt">{v.collabB}</text>
        </g>
      </svg>
    </div>
  );
}
