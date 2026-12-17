import React, { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUpLeft, ChevronRight, Network, Play } from "lucide-react";
import type { PitchSlideV2 } from "@loomind/core";
import { useEditorI18n } from "../i18n.js";
import type { StoryBranch, StoryTopic } from "./presentation-map.js";

interface LivingMapProps {
  branches: StoryBranch[];
  title: string;
  slides: PitchSlideV2[];
  current: number;
  currentBranch: StoryBranch | undefined;
  onChoose: (index: number, branchId: string) => void;
}

function ReasoningTree({ topics }: { topics: StoryTopic[] }) {
  return (
    <ul className="space-y-3 border-l border-indigo-300/30 pl-4 text-sm text-indigo-100">
      {topics.map(topic => <li key={topic.id} className="relative wrap-anywhere before:absolute before:top-2.5 before:-left-4 before:w-3 before:border-t before:border-indigo-300/30">
        {topic.children.length ? <details>
          <summary className="cursor-pointer py-1 hover:text-white">{topic.title}</summary>
          <ReasoningTree topics={topic.children} />
        </details> : topic.title}
      </li>)}
    </ul>
  );
}

export function LivingMap({ branches, title, slides, current, currentBranch, onChoose }: LivingMapProps) {
  const { t: { pitch } } = useEditorI18n();
  const [selected, setSelected] = useState<string>();
  const active = branches.find(branch => branch.id === selected) ?? currentBranch ?? branches[0];
  return (
    <div data-pitch-map="" className="mx-auto grid w-full max-w-6xl gap-6 py-4 md:grid-cols-[minmax(0,4fr)_minmax(0,5fr)] md:items-center md:gap-12 md:py-10">
      <div className="min-w-0">
        <div className="mb-4 flex items-center gap-3 text-xl font-semibold tracking-tight sm:text-3xl">
          <Network className="size-7 shrink-0 text-indigo-300" /><span className="line-clamp-3 wrap-anywhere">{title}</span>
        </div>
        <p className="mb-5 text-sm text-slate-400">{pitch.mapHint}</p>
        <div className="ml-3 flex max-h-[33dvh] flex-col gap-2 overflow-auto border-l border-indigo-300/30 pr-1 pl-5 md:max-h-[55dvh]">
          {branches.map(branch => (
            <button key={branch.id} type="button" data-pitch-branch={branch.id} aria-pressed={branch === active}
              onClick={() => setSelected(branch.id)}
              className="relative flex min-h-12 shrink-0 items-center gap-3 rounded-xl border border-white/10 bg-white/4 px-4 py-3 text-left text-sm text-slate-400 transition before:absolute before:top-1/2 before:-left-5 before:w-5 before:border-t before:border-indigo-300/30 hover:bg-white/10 focus-visible:outline-indigo-300 focus-visible:-outline-offset-2 aria-pressed:border-indigo-300/60 aria-pressed:bg-indigo-400/15 aria-pressed:text-white">
              <span className="line-clamp-2 flex-1 wrap-anywhere">{branch.title}</span>
              {branch === currentBranch && <Play className="size-3 fill-indigo-300 text-indigo-300" aria-hidden="true" />}
              <span className="font-mono text-xs">{branch.pages.length}</span><ChevronRight className="size-4" />
            </button>
          ))}
        </div>
      </div>
      {active && <div key={active.id} className="lm-pitch-branch-reveal min-w-0 rounded-3xl border border-indigo-200/15 bg-[#151a2c] p-4 sm:p-6">
        <div className="mb-4 line-clamp-2 text-lg font-semibold wrap-anywhere text-indigo-200">{active.title}</div>
        <div className="space-y-2 md:max-h-[52dvh] md:overflow-auto">
          {active.pages.map(index => {
            const slide = slides[index];
            return <button key={index} type="button" data-pitch-map-page={index} aria-current={index === current ? "step" : undefined}
              aria-label={pitch.goToSlide(index + 1, slide.headline)} onClick={() => onChoose(index, active.id)}
              className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-white/10 px-4 py-3 text-left hover:bg-white/10 focus-visible:-outline-offset-2 aria-current:border-indigo-300 aria-current:bg-indigo-400/15">
              <span className="font-mono text-xs text-indigo-300">{String(index + 1).padStart(2, "0")}</span>
              <span className="min-w-0 flex-1"><span className="block text-xs text-slate-400">{pitch.archetypeNames[slide.archetype]}</span>
                <span className="line-clamp-3 font-medium wrap-anywhere">{slide.headline}</span></span>
              <Play className="size-4 shrink-0 text-indigo-200" />
            </button>;
          })}
          {active.topics.length > 0 && <details open className="mt-4 rounded-xl bg-black/15 p-3">
            <summary className="min-h-10 cursor-pointer py-2 text-sm text-indigo-200">{pitch.mapTopics} · {active.topics.length}</summary>
            <ReasoningTree topics={active.topics} />
          </details>}
        </div>
      </div>}
    </div>
  );
}

export function PresentationPanel({ title, onClose, children, returnTo, closeLabel }: {
  title: string; closeLabel?: string; onClose: () => void; children: React.ReactNode; returnTo: React.RefObject<HTMLElement | null>;
}) {
  const { t: { pitch } } = useEditorI18n();
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Content data-editor-theme="dark" data-pitch-panel="" aria-describedby={undefined}
        onCloseAutoFocus={event => { event.preventDefault(); returnTo.current?.focus({ preventScroll: true }); }}
        className="lm-editor-theme fixed inset-0 z-[95] flex flex-col bg-[#090d18] text-slate-100 outline-none">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-8">
          <Dialog.Title className="text-sm font-semibold tracking-wide text-indigo-200">{title}</Dialog.Title>
          <Dialog.Close className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/20 px-4 text-sm hover:bg-white/10">
            <ArrowUpLeft className="size-4" />{closeLabel ?? pitch.mapReturn}
          </Dialog.Close>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-8">{children}</div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
