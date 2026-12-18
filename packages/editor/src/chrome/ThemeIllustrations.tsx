import { useState } from "react";
import { Ban, Check, ChevronLeft, ChevronRight, Search, Sparkles } from "lucide-react";
import {
  getIllustrationLabel, richTextToPlainText, searchIllustrations, suggestIllustration, themeIllustrationSrc,
  type MindmapTopic,
} from "@loomind/core";
import { useEditorI18n } from "../i18n.js";

interface ThemeIllustrationsProps {
  root: MindmapTopic;
  topicId: string;
  onSelectTopic: (topicId: string) => void;
  enabled: boolean;
  onEnable: () => void;
  onPick: (topicId: string, choice: MindmapTopic["illustrationId"]) => void;
}

export function ThemeIllustrations({ root, topicId, onSelectTopic, enabled, onEnable, onPick }: ThemeIllustrationsProps) {
  const { locale, t } = useEditorI18n();
  const text = t.format.studio;
  const [query, setQuery] = useState("");
  const results = searchIllustrations(query);
  const topics = [root, ...root.children];
  const index = Math.max(0, topics.findIndex(item => item.id === topicId));
  const topic = topics[index];
  const suggested = suggestIllustration(topic, index === 0 ? undefined : index - 1);
  const occupied = Boolean(topic.image || topic.stickerId);
  const choice = topic.illustrationId;
  const label = getIllustrationLabel(suggested, locale);

  return (
    <div className="lm-studio-artwork">
      <div className="lm-art-controls">
        {!enabled ? (
          <button type="button" className="lm-art-enable" onClick={onEnable}><Sparkles size={15} />{text.enableArt}</button>
        ) : (
          <>
            <div className="flex items-center gap-1">
              <button type="button" className="lm-studio-icon" aria-label={text.previousTopic} disabled={index === 0}
                onClick={() => onSelectTopic(topics[index - 1].id)}><ChevronLeft size={16} /></button>
              <select className="min-w-0 flex-1" aria-label={text.artTopic} value={topic.id} onChange={event => onSelectTopic(event.target.value)}>
                {topics.map((item, position) => (
                  <option key={item.id} value={item.id}>{position ? `${position}. ` : ""}{richTextToPlainText(item.title) || t.a11y.untitledTopic}</option>
                ))}
              </select>
              <button type="button" className="lm-studio-icon" aria-label={text.nextTopic} disabled={index === topics.length - 1}
                onClick={() => onSelectTopic(topics[index + 1].id)}><ChevronRight size={16} /></button>
            </div>
            {occupied ? <p role="status" className="text-center text-xs text-[var(--lm-text-secondary)]">{text.occupied}</p> : (
              <div className="lm-art-modes">
                <button type="button" aria-pressed={!choice} onClick={() => onPick(topic.id, undefined)} title={`${text.autoArt} · ${label}`}>
                  <img alt="" src={themeIllustrationSrc(suggested, false)} />
                  <span className="truncate">{text.autoArt} · {label}</span>
                </button>
                <button type="button" aria-pressed={choice === "none"} onClick={() => onPick(topic.id, "none")}>
                  <Ban size={13} />{text.noArt}
                </button>
              </div>
            )}
          </>
        )}
      </div>
      <div className="lm-art-grid" role="group" aria-label={text.artwork}>
        <label className="lm-art-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" aria-label={text.searchArt} placeholder={text.searchArt} value={query}
            onChange={event => setQuery(event.target.value)} />
          <span aria-live="polite">{results.length}</span>
        </label>
        {!results.length && <p className="col-span-full p-3 text-center text-[var(--lm-text-secondary)]" role="status">{t.cmdk.empty}</p>}
        {results.map(id => {
          const name = getIllustrationLabel(id, locale);
          const active = enabled && !occupied && choice === id;
          return (
            <button key={id} type="button" title={name} aria-pressed={active} disabled={!enabled || occupied}
              data-suggested={enabled && !occupied && !choice && suggested === id} onClick={() => onPick(topic.id, id)}>
              <img alt="" draggable={false} src={themeIllustrationSrc(id, false)} />
              <span className="block w-full truncate">{name}</span>
              {active && <Check className="absolute top-1 right-1" size={13} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
