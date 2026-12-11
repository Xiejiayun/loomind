import React from "react";
import { hex8ToCss, type PresentationThemeSpec, type SlideChartSeries } from "@loomind/core";

// ============================================================================
// PitchChart: Lightweight (~240-line) deterministic native SVG chart renderer
// Zero heavy chart library dependencies. Supports bar, col, line, doughnut
// with tabular numerals, direct data labels, unit/sample footnotes, and
// guaranteed dark-theme legibility (obsidian-atelier, midnight-tech).
// ============================================================================

export interface PitchChartProps {
  chartType: "bar" | "col" | "line" | "doughnut";
  categories: string[];
  series: SlideChartSeries[];
  unit?: string;
  sampleNote?: string;
  theme: PresentationThemeSpec;
}

function formatNumber(val: number, unit?: string): string {
  const formatted = Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, "");
  if (!unit) return formatted;
  if (unit === "%" || unit === "x") return `${formatted}${unit}`;
  if (unit === "$" || unit === "¥" || unit === "€" || unit === "£") return `${unit}${formatted}`;
  return `${formatted}${unit.length <= 2 ? unit : ` ${unit}`}`;
}

function formatTickNumber(val: number, span: number, unit?: string): string {
  const rounded = span < 4 ? Math.round(val * 100) / 100 : Math.round(val);
  const formatted =
    Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, "");
  if (!unit) return formatted;
  if (unit === "%" || unit === "x") return `${formatted}${unit}`;
  if (unit === "$" || unit === "¥" || unit === "€" || unit === "£") return `${unit}${formatted}`;
  return `${formatted}${unit.length <= 2 ? unit : ` ${unit}`}`;
}

export const PitchChart: React.FC<PitchChartProps> = ({
  chartType,
  categories,
  series,
  unit,
  sampleNote,
  theme,
}) => {
  const primaryInk = hex8ToCss(theme.textPrimary);
  const secondaryInk = hex8ToCss(theme.textSecondary);
  const mutedInk = hex8ToCss(theme.textMuted);
  const gridColor = hex8ToCss(theme.borderHairline);
  const axisColor = hex8ToCss(theme.borderStrong);
  const surfaceBg = hex8ToCss(theme.bgSurface);

  const safeCategories = categories.length > 0 ? categories : ["Item"];
  const safeSeries = series.length > 0 ? series : [{ name: "Series", values: [0] }];
  const allVals = safeSeries.flatMap((s) => s.values.map((v) => (Number.isFinite(v) ? v : 0)));
  const rawMin = allVals.length > 0 ? Math.min(0, ...allVals) : 0;
  const rawMax = allVals.length > 0 ? Math.max(0, ...allVals) : 1;
  const niceMin = rawMin < 0 ? (Math.abs(rawMin) < 2 ? Math.floor(rawMin * 11.5) / 10 : Math.floor(rawMin * 1.15)) : 0;
  const niceMax =
    rawMax > 0
      ? (rawMax < 2 ? Math.ceil(rawMax * 11.5) / 10 : Math.ceil(rawMax * 1.15))
      : niceMin === 0
        ? 1
        : 0;
  const niceSpan = Math.max(1e-6, niceMax - niceMin);

  const w = 720;
  const h = 420;
  const showLegend = safeSeries.length > 1 && chartType !== "doughnut";
  const legendH = showLegend ? 32 : 0;
  const footerH = sampleNote ? 28 : 0;

  if (chartType === "doughnut") {
    const firstSeries = safeSeries[0];
    const vals = safeCategories.map((_, i) => Math.max(0, firstSeries.values[i] ?? 0));
    const rawSum = vals.reduce((a, b) => a + b, 0);
    const total = rawSum > 0 ? rawSum : 1;
    const cx = 215;
    const cy = (h - footerH) / 2;
    const outerR = 132;
    const innerR = 76;
    let angle = -Math.PI / 2;

    const slices = vals.map((v, i) => {
      const frac = v / total;
      const start = angle;
      const end = angle + Math.max(0.01, frac * Math.PI * 2);
      angle = end;
      const largeArc = frac > 0.5 ? 1 : 0;
      const x1 = cx + outerR * Math.cos(start);
      const y1 = cy + outerR * Math.sin(start);
      const x2 = cx + outerR * Math.cos(end);
      const y2 = cy + outerR * Math.sin(end);
      const ix1 = cx + innerR * Math.cos(end);
      const iy1 = cy + innerR * Math.sin(end);
      const ix2 = cx + innerR * Math.cos(start);
      const iy2 = cy + innerR * Math.sin(start);
      const d =
        frac >= 0.999
          ? `M ${cx} ${cy - outerR} A ${outerR} ${outerR} 0 1 1 ${cx - 0.1} ${cy - outerR} Z M ${cx} ${cy - innerR} A ${innerR} ${innerR} 0 1 0 ${cx - 0.1} ${cy - innerR} Z`
          : `M ${x1} ${y1} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2} L ${ix1} ${iy1} A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2} Z`;
      return {
        d,
        color: hex8ToCss(theme.seriesColors[i % theme.seriesColors.length]),
        label: safeCategories[i] ?? `#${i + 1}`,
        val: v,
        pct: Math.round(frac * 100),
      };
    });

    return (
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-full w-full"
        data-chart-type="doughnut"
        role="img"
        aria-label={firstSeries.name}
        style={{ fontFamily: theme.fontBody }}
      >
        {slices.map((sl, i) => (
          <path key={i} d={sl.d} fill={sl.color} stroke={surfaceBg} strokeWidth={2} />
        ))}
        {/* Center total */}
        <text
          x={cx}
          y={cy - 4}
          textAnchor="middle"
          fontSize={26}
          fontWeight={800}
          fill={primaryInk}
          style={{ fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" }}
        >
          {formatNumber(total, unit)}
        </text>
        <text x={cx} y={cy + 20} textAnchor="middle" fontSize={13} fill={mutedInk}>
          {firstSeries.name.slice(0, 18)}
        </text>
        {/* Clean right-hand direct value list */}
        {slices.map((sl, i) => {
          const ly = 54 + i * Math.min(46, Math.floor((h - footerH - 80) / Math.max(1, slices.length)));
          return (
            <g key={`row-${i}`} transform={`translate(390, ${ly})`}>
              <rect width={16} height={16} rx={4} fill={sl.color} />
              <text x={26} y={13} fontSize={16} fontWeight={600} fill={primaryInk}>
                {sl.label.slice(0, 16)}
              </text>
              <text
                x={306}
                y={13}
                textAnchor="end"
                fontSize={16}
                fontWeight={700}
                fill={secondaryInk}
                style={{ fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" }}
              >
                {formatNumber(sl.val, unit)} ({sl.pct}%)
              </text>
            </g>
          );
        })}
        {sampleNote && (
          <text x={24} y={h - 8} fontSize={13} fill={mutedInk}>
            {sampleNote}
          </text>
        )}
      </svg>
    );
  }

  if (chartType === "bar") {
    // Horizontal bar chart with direct right-hand numeric data labels
    const padL = 148;
    const padR = 88;
    const padT = 22 + legendH;
    const padB = 30 + footerH;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const rowStep = plotH / Math.max(1, safeCategories.length);
    const barH = Math.min(28, Math.max(10, (rowStep - 14) / safeSeries.length));

    const valToX = (v: number) => padL + ((v - niceMin) / niceSpan) * plotW;
    const zeroX = valToX(0);

    return (
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-full w-full"
        data-chart-type="bar"
        role="img"
        aria-label={safeSeries.map((s) => s.name).join(", ")}
        style={{ fontFamily: theme.fontBody }}
      >
        {showLegend && (
          <g transform="translate(24, 10)">
            {safeSeries.map((s, si) => (
              <g key={si} transform={`translate(${si * 160}, 0)`}>
                <rect width={13} height={13} rx={3} fill={hex8ToCss(theme.seriesColors[si % theme.seriesColors.length])} />
                <text x={19} y={11} fontSize={13} fontWeight={600} fill={secondaryInk}>
                  {s.name.slice(0, 18)}
                </text>
              </g>
            ))}
          </g>
        )}
        {[0, 0.25, 0.5, 0.75, 1].map((tick, ti) => {
          const x = padL + plotW * tick;
          const tickVal = niceMin + niceSpan * tick;
          return (
            <g key={ti}>
              <line x1={x} x2={x} y1={padT} y2={padT + plotH} stroke={ti === 0 ? axisColor : gridColor} strokeDasharray={ti === 0 ? undefined : "4 4"} />
              <text
                x={x}
                y={padT + plotH + 18}
                textAnchor="middle"
                fontSize={12}
                fill={mutedInk}
                style={{ fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" }}
              >
                {formatTickNumber(tickVal, niceSpan, unit)}
              </text>
            </g>
          );
        })}
        {niceMin < 0 && (
          <line x1={zeroX} x2={zeroX} y1={padT} y2={padT + plotH} stroke={axisColor} strokeWidth={1.5} />
        )}
        {safeCategories.map((cat, ci) => {
          const rowTop = padT + ci * rowStep + (rowStep - barH * safeSeries.length) / 2;
          return (
            <g key={ci}>
              <text
                x={padL - 12}
                y={rowTop + (barH * safeSeries.length) / 2 + 5}
                textAnchor="end"
                fontSize={15}
                fontWeight={600}
                fill={primaryInk}
              >
                {cat.slice(0, 14)}
              </text>
              {safeSeries.map((s, si) => {
                const raw = s.values[ci] ?? 0;
                const v = Number.isFinite(raw) ? raw : 0;
                const vx = valToX(v);
                const bx = Math.min(zeroX, vx);
                const bw = Math.max(3, Math.abs(vx - zeroX));
                const by = rowTop + si * barH;
                const color = hex8ToCss(theme.seriesColors[si % theme.seriesColors.length]);
                return (
                  <g key={si}>
                    <rect x={bx} y={by + 1} width={bw} height={Math.max(6, barH - 3)} rx={5} fill={color} />
                    <text
                      x={v < 0 ? bx - 6 : bx + bw + 8}
                      y={by + barH * 0.72}
                      textAnchor={v < 0 ? "end" : "start"}
                      fontSize={14}
                      fontWeight={700}
                      fill={primaryInk}
                      style={{ fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" }}
                    >
                      {formatNumber(v, unit)}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
        {sampleNote && (
          <text x={24} y={h - 6} fontSize={13} fill={mutedInk}>
            {sampleNote}
          </text>
        )}
      </svg>
    );
  }

  // Vertical column ("col") or Line ("line") chart
  const padL = 68;
  const padR = 26;
  const padT = 34 + legendH;
  const padB = 54 + footerH;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const valToY = (v: number) => padT + plotH * (1 - (v - niceMin) / niceSpan);
  const zeroY = valToY(0);

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-full w-full"
      data-chart-type={chartType}
      role="img"
      aria-label={safeSeries.map((s) => s.name).join(", ")}
      style={{ fontFamily: theme.fontBody }}
    >
      {showLegend && (
        <g transform="translate(24, 8)">
          {safeSeries.map((s, si) => (
            <g key={si} transform={`translate(${si * 160}, 0)`}>
              <rect width={13} height={13} rx={3} fill={hex8ToCss(theme.seriesColors[si % theme.seriesColors.length])} />
              <text x={19} y={11} fontSize={13} fontWeight={600} fill={secondaryInk}>
                {s.name.slice(0, 18)}
              </text>
            </g>
          ))}
        </g>
      )}
      {[0, 0.25, 0.5, 0.75, 1].map((tick, ti) => {
        const y = padT + plotH * (1 - tick);
        const tickVal = niceMin + niceSpan * tick;
        return (
          <g key={ti}>
            <line x1={padL} x2={w - padR} y1={y} y2={y} stroke={ti === 0 ? axisColor : gridColor} strokeDasharray={ti === 0 ? undefined : "4 4"} />
            <text
              x={padL - 10}
              y={y + 4}
              textAnchor="end"
              fontSize={12}
              fill={mutedInk}
              style={{ fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" }}
            >
              {formatTickNumber(tickVal, niceSpan, unit)}
            </text>
          </g>
        );
      })}
      {niceMin < 0 && (
        <line x1={padL} x2={w - padR} y1={zeroY} y2={zeroY} stroke={axisColor} strokeWidth={1.5} />
      )}
      {chartType === "line"
        ? safeSeries.map((s, si) => {
            const color = hex8ToCss(theme.seriesColors[si % theme.seriesColors.length]);
            const pts = safeCategories.map((_, ci) => {
              const raw = s.values[ci] ?? 0;
              const v = Number.isFinite(raw) ? raw : 0;
              const x =
                padL +
                (safeCategories.length <= 1 ? plotW / 2 : (ci / (safeCategories.length - 1)) * plotW);
              const y = valToY(v);
              return { x, y, v };
            });
            const areaBaseY = Math.min(padT + plotH, Math.max(padT, zeroY));
            const areaPath =
              pts.length >= 2
                ? `M ${pts[0].x} ${areaBaseY} L ${pts.map((p) => `${p.x} ${p.y}`).join(" L ")} L ${pts[pts.length - 1].x} ${areaBaseY} Z`
                : "";
            return (
              <g key={si}>
                {areaPath && (
                  <path
                    d={areaPath}
                    fill={color}
                    fillOpacity={theme.isDark ? 0.14 : 0.09}
                  />
                )}
                <polyline
                  fill="none"
                  stroke={color}
                  strokeWidth={3.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={pts.map((p) => `${p.x},${p.y}`).join(" ")}
                />
                {pts.map((p, ci) => (
                  <g key={ci}>
                    <circle cx={p.x} cy={p.y} r={5.5} fill={color} stroke={surfaceBg} strokeWidth={2} />
                    <text
                      x={p.x}
                      y={p.v < 0 ? p.y + 18 : p.y - 12}
                      textAnchor="middle"
                      fontSize={13}
                      fontWeight={700}
                      fill={primaryInk}
                      style={{ fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" }}
                    >
                      {formatNumber(p.v, unit)}
                    </text>
                  </g>
                ))}
              </g>
            );
          })
        : safeCategories.map((cat, ci) => {
            const groupW = plotW / Math.max(1, safeCategories.length);
            const barW = Math.min(54, Math.max(14, (groupW - 22) / safeSeries.length));
            const groupX = padL + ci * groupW + (groupW - barW * safeSeries.length) / 2;
            return (
              <g key={ci}>
                {safeSeries.map((s, si) => {
                  const raw = s.values[ci] ?? 0;
                  const v = Number.isFinite(raw) ? raw : 0;
                  const vy = valToY(v);
                  const by = Math.min(zeroY, vy);
                  const bh = Math.max(3, Math.abs(vy - zeroY));
                  const bx = groupX + si * barW;
                  const color = hex8ToCss(theme.seriesColors[si % theme.seriesColors.length]);
                  return (
                    <g key={si}>
                      <rect x={bx + 2} y={by} width={Math.max(8, barW - 4)} height={bh} rx={5} fill={color} />
                      <text
                        x={bx + barW / 2}
                        y={v < 0 ? by + bh + 15 : by - 8}
                        textAnchor="middle"
                        fontSize={13}
                        fontWeight={700}
                        fill={primaryInk}
                        style={{ fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" }}
                      >
                        {formatNumber(v, unit)}
                      </text>
                    </g>
                  );
                })}
                <text x={padL + ci * groupW + groupW / 2} y={padT + plotH + 24} textAnchor="middle" fontSize={14} fontWeight={600} fill={secondaryInk}>
                  {cat.slice(0, 12)}
                </text>
              </g>
            );
          })}
      {chartType === "line" &&
        safeCategories.map((cat, ci) => {
          const x =
            padL +
            (safeCategories.length <= 1 ? plotW / 2 : (ci / (safeCategories.length - 1)) * plotW);
          return (
            <text key={`cat-${ci}`} x={x} y={padT + plotH + 24} textAnchor="middle" fontSize={14} fontWeight={600} fill={secondaryInk}>
              {cat.slice(0, 12)}
            </text>
          );
        })}
      {sampleNote && (
        <text x={padL} y={h - 6} fontSize={13} fill={mutedInk}>
          {sampleNote}
        </text>
      )}
    </svg>
  );
};
