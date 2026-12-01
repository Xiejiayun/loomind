import React, { useEffect, useState } from "react";
import { MAX_EQUATION_LATEX_LENGTH } from "@loomind/core";

interface EquationViewProps {
  latex: string;
}

export const EquationView: React.FC<EquationViewProps> = React.memo(({ latex }) => {
  const [html, setHtml] = useState<string | null>(null);
  const tooLong = latex.length > MAX_EQUATION_LATEX_LENGTH;

  useEffect(() => {
    if (tooLong) {
      setHtml(null);
      return;
    }
    let cancelled = false;
    Promise.all([import("katex"), import("katex/dist/katex.min.css")])
      .then(([katexMod]) => {
        if (cancelled) return;
        const katex = katexMod.default ?? katexMod;
        const rendered = katex.renderToString(latex, {
          throwOnError: false,
          displayMode: false,
          maxExpand: 500,
          maxSize: 20,
        });
        setHtml(rendered);
      })
      .catch(() => {
        if (!cancelled) setHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [latex, tooLong]);

  if (!html) {
    return (
      <div className="mt-1 rounded bg-black/5 px-1.5 py-0.5 font-mono text-[11px]">
        {tooLong ? `${latex.slice(0, 120)}…` : latex}
      </div>
    );
  }

  return (
    <div
      className="mt-1 overflow-x-auto text-xs"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
EquationView.displayName = "EquationView";
