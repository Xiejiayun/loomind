import type { Locale } from "@loomind/core";
import { getEditorMessages } from "../i18n.js";
import type { ChartDataSection } from "./chart-presentation.js";

export function ChartDataNotes({ sections, locale }: { sections: ChartDataSection[]; locale: Locale }) {
  if (!sections.length) return null;
  const label = getEditorMessages(locale).pitch.chart.data;
  return <section aria-label={label} data-pitch-chart-data="true" className="min-w-0 border-t border-current/15 pt-2 text-sm">
    {sections.map((section, index) => <details key={`${index}:${section.blockId}`} data-pitch-chart-block={section.blockId}>
      <summary className="min-h-11 cursor-pointer py-3 font-semibold focus-visible:outline-2 focus-visible:outline-indigo-400">
        {label} {index + 1}
      </summary>
      <pre className="m-0 whitespace-pre-wrap break-words pb-3 font-sans text-sm leading-6 [overflow-wrap:anywhere]">{section.description}</pre>
    </details>)}
  </section>;
}
