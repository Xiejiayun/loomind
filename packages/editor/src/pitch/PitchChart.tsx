import React, { useId } from "react";
import {
  formatPitchChartShare, formatPitchChartTick, formatPitchChartValue,
  getPitchChartNumberFormat, hex8ToCss, projectPitchChart,
  type Locale, type PitchChartInput, type PresentationThemeSpec,
} from "@loomind/core";
import { getEditorMessages } from "../i18n.js";
import { chartShowsValues, chartStatusText, chartTextWidth, describeChartForDelivery, fitChartLabel, fitChartName, wrapChartText } from "./chart-presentation.js";

export interface PitchChartProps extends PitchChartInput { theme: PresentationThemeSpec; locale?: Locale; title?: string }
interface LabelBox { x: number; y: number; w: number; h: number }
const WIDTH = 720, HEIGHT = 420;

/** Geometry only: validity, signs, domains and formats are shared with PowerPoint. */
export const PitchChart: React.FC<PitchChartProps> = ({ theme, locale = "en", title, ...input }) => {
  const id = useId();
  const projection = projectPitchChart(input);
  const messages = getEditorMessages(locale).pitch.chart;
  const status = chartStatusText(projection, locale);
  const primary = hex8ToCss(theme.textPrimary), secondary = hex8ToCss(theme.textSecondary);
  const muted = hex8ToCss(theme.textMuted), grid = hex8ToCss(theme.borderHairline);
  const axis = hex8ToCss(theme.borderStrong), surface = hex8ToCss(theme.bgSurface);
  const color = (index: number) => hex8ToCss(theme.seriesColors[index % theme.seriesColors.length]);
  const numericStyle = { fontFamily: theme.fontMono, fontVariantNumeric: "tabular-nums" } as const;
  const description = describeChartForDelivery(input, projection, locale);
  const frame = (children: React.ReactNode) => (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-full w-full" role="img"
      data-chart-state={projection.status} data-chart-requested-type={input.chartType}
      data-chart-type={projection.status === "ready" ? projection.renderType : undefined}
      data-chart-notice={projection.status === "ready" ? projection.notice : undefined}
      data-chart-axis-min={projection.status === "ready" ? projection.domain?.min : undefined}
      data-chart-axis-max={projection.status === "ready" ? projection.domain?.max : undefined}
      aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} style={{ fontFamily: theme.fontBody }}>
      <title id={`${id}-title`}>{title || input.series?.map(series => series.name).join(", ") || messages.data}</title>
      <desc id={`${id}-description`}>{description}</desc>{children}
    </svg>
  );
  if (projection.status !== "ready") return frame(<>
    {wrapChartText(status!, 620, 20, 3).map((line, index) => <text key={index} data-chart-status="true"
      x={360} y={178 + index * 30} textAnchor="middle" fontSize={20} fontWeight={600} fill={primary}>{line}</text>)}
    <text x={360} y={300} textAnchor="middle" fontSize={14} fill={secondary}>{messages.detailsCue}</text>
  </>);

  const { categories, series, renderType, domain } = projection;
  const format = getPitchChartNumberFormat([...series.flatMap(item => item.values), ...(projection.doughnut ? [projection.doughnut.total] : [])], domain?.ticks ?? [], projection.unit);
  const value = (number: number) => formatPitchChartValue(number, format);
  const noticeLines = status ? wrapChartText(status, 688, 13, 2) : [];
  const unitLines = format.unitMode === "once" && input.unit ? wrapChartText(`${messages.unit}: ${input.unit}`, 688, 13, 1) : [];
  const sampleLines = input.sampleNote ? wrapChartText(input.sampleNote, 688, 12, 2) : [];
  const legendRows = series.length > 1 ? Math.ceil(series.length / 3) : 0;
  const top = 14 + (noticeLines.length + unitLines.length) * 19 + legendRows * 23;
  const bottom = HEIGHT - 32 - sampleLines.length * 17;
  const furniture = <>
    {[...noticeLines, ...unitLines].map((line, index) => <text key={index} data-chart-label="notice-unit"
      x={16} y={23 + index * 19} fontSize={13} fontWeight={status && index < noticeLines.length ? 600 : 400} fill={secondary}>{line}</text>)}
    {series.length > 1 && series.map((item, index) => <g key={item.sourceIndex}
      transform={`translate(${16 + (index % 3) * 232}, ${14 + (noticeLines.length + unitLines.length) * 19 + Math.floor(index / 3) * 23})`}>
      <rect width={12} height={12} rx={2} fill={color(item.sourceIndex)} />
      <text data-chart-label="legend" x={19} y={11} fontSize={13} fontWeight={600} fill={secondary}>{fitChartName(item.name, 201, 13, item.sourceIndex)}</text>
    </g>)}
    {sampleLines.map((line, index) => <text key={index} data-chart-label="sample" x={16}
      y={HEIGHT - 29 - (sampleLines.length - 1 - index) * 17} fontSize={12} fill={muted}>{line}</text>)}
    <text data-chart-details-cue="true" x={16} y={HEIGHT - 8} fontSize={12} fill={muted}>{messages.detailsCue}</text>
  </>;

  if (renderType === "doughnut") {
    const { total, fractions, allZero } = projection.doughnut!;
    const cx = 180, cy = (top + bottom) / 2;
    const radius = Math.min(125, (bottom - top) / 2 - 20), inner = radius * 0.59;
    let angle = -Math.PI / 2;
    const slices = fractions.map((fraction, index) => {
      const start = angle, end = start + fraction * Math.PI * 2;
      angle = end;
      if (fraction === 0) return null;
      const point = (r: number, a: number) => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
      const path = fraction === 1
        ? `M ${cx} ${cy - radius} A ${radius} ${radius} 0 1 1 ${cx} ${cy + radius} A ${radius} ${radius} 0 1 1 ${cx} ${cy - radius} Z M ${cx} ${cy - inner} A ${inner} ${inner} 0 1 0 ${cx} ${cy + inner} A ${inner} ${inner} 0 1 0 ${cx} ${cy - inner} Z`
        : `M ${point(radius, start)} A ${radius} ${radius} 0 ${fraction > 0.5 ? 1 : 0} 1 ${point(radius, end)} L ${point(inner, end)} A ${inner} ${inner} 0 ${fraction > 0.5 ? 1 : 0} 0 ${point(inner, start)} Z`;
      return <path key={index} data-chart-mark="slice" data-chart-category-index={categories[index].sourceIndex}
        data-chart-series-index={series[0].sourceIndex} data-chart-value={series[0].values[index]}
        d={path} fill={color(categories[index].sourceIndex)} fillRule="evenodd" />;
    });
    const totalLabel = value(total);
    const totalFont = Math.min(27, Math.max(12, inner * 1.8 / Math.max(1, chartTextWidth(totalLabel, 1))));
    const rowHeight = (bottom - top) / categories.length;
    const shares = !allZero && categories.length <= 6 && rowHeight >= 38;
    return frame(<>{furniture}
      {allZero && <circle data-chart-empty-ring="true" cx={cx} cy={cy} r={(radius + inner) / 2}
        fill="none" stroke={grid} strokeWidth={radius - inner} />}
      {slices}
      <text data-chart-total="true" x={cx} y={cy} textAnchor="middle" fontSize={totalFont} fontWeight={800} fill={primary} style={numericStyle}>{totalLabel}</text>
      <text x={cx} y={cy + 23} textAnchor="middle" fontSize={13} fill={muted}>{messages.total}</text>
      {allZero && <text data-chart-status="true" x={cx} y={cy + radius + 15} textAnchor="middle" fontSize={12} fill={secondary}>{fitChartLabel(messages.allZero, 310, 12)}</text>}
      {categories.map((category, index) => {
        const y = top + rowHeight * index + rowHeight / 2;
        const number = value(series[0].values[index]);
        const numberFont = Math.min(14, Math.max(10, 140 / Math.max(1, chartTextWidth(number, 1))));
        return <g key={category.sourceIndex}>
          <rect x={352} y={y - 10} width={11} height={11} rx={2} fill={color(category.sourceIndex)} />
          <text data-chart-label="category" x={371} y={y} fontSize={13} fontWeight={600} fill={primary}>{fitChartName(category.label, 176, 13, category.sourceIndex)}</text>
          <text data-chart-label="value" x={704} y={y} textAnchor="end" fontSize={numberFont} fontWeight={700} fill={secondary} style={numericStyle}>{number}</text>
          {shares && <text data-chart-label="share" x={371} y={y + 17} fontSize={11} fill={muted}>
            {fitChartLabel(`${messages.share}: ${formatPitchChartShare(fractions[index])}`, 330, 11)}
          </text>}
        </g>;
      })}
    </>);
  }

  const ticks = domain!.ticks;
  const tickWidth = Math.max(...ticks.map(tick => chartTextWidth(formatPitchChartTick(tick, format), 12)));
  const left = renderType === "bar" ? (domain!.min < 0 ? 236 : 164) : Math.max(66, Math.min(180, tickWidth + 26));
  const right = renderType === "bar" ? 616 : 686;
  const plotTop = top + 22, plotBottom = bottom - 30;
  const plotWidth = right - left, plotHeight = plotBottom - plotTop;
  const ratio = (number: number) => (number - domain!.min) / (domain!.max - domain!.min);
  const toX = (number: number) => left + ratio(number) * plotWidth;
  const toY = (number: number) => plotBottom - ratio(number) * plotHeight;
  const zeroX = toX(0), zeroY = toY(0);
  const marks: React.ReactNode[] = [], labels: React.ReactNode[] = [], categoryLabels: React.ReactNode[] = [];
  const occupied: LabelBox[] = [];
  const putLabel = (key: string, text: string, x: number, y: number, anchor: "start" | "middle" | "end") => {
    const width = chartTextWidth(text, 13);
    const box = { x: x - (anchor === "middle" ? width / 2 : anchor === "end" ? width : 0), y: y - 13, w: width, h: 17 };
    if (box.x < (renderType === "bar" ? 146 : 12) || box.x + box.w > WIDTH - 10 || box.y < top || box.y + box.h > bottom - 20 ||
      occupied.some(other => box.x < other.x + other.w + 6 && box.x + box.w + 6 > other.x && box.y < other.y + other.h + 3 && box.y + box.h + 3 > other.y)) return;
    occupied.push(box);
    labels.push(<text key={key} data-chart-label="value" x={x} y={y} textAnchor={anchor}
      fontSize={13} fontWeight={700} fill={primary} style={numericStyle}>{text}</text>);
  };
  const showValues = chartShowsValues(projection);
  // Mobile fallback glyphs can occupy 19.1 units at 12px; reserve a gap too.
  const categoryLabelStride = renderType === "bar" ? Math.max(1, Math.ceil(22 / (plotHeight / categories.length))) : 1;
  for (const [ci, category] of categories.entries()) {
    const band = (renderType === "bar" ? plotHeight : plotWidth) / categories.length;
    const gap = Math.min(12, band * 0.22), step = (band - gap) / series.length;
    const thickness = step - Math.min(2, step * 0.2);
    const categoryX = renderType === "line" ? left + (categories.length === 1 ? plotWidth / 2 : ci / (categories.length - 1) * plotWidth) : left + (ci + 0.5) * band;
    const categoryY = plotTop + (ci + 0.5) * band;
    const lineEndpoint = renderType === "line" && categories.length > 1 && (ci === 0 || ci === categories.length - 1);
    // Inward-facing endpoint labels share their interval with a centered neighbor.
    const categorySpan = renderType === "line" ? plotWidth / Math.max(1, categories.length - 1) / (lineEndpoint ? 2 : 1) : band;
    const categoryWidth = renderType === "bar" ? 132 : Math.max(10, categorySpan - 12);
    if (ci % categoryLabelStride === 0) categoryLabels.push(<text key={ci} data-chart-label="category"
      x={renderType === "bar" ? 144 : categoryX} y={renderType === "bar" ? categoryY + 4 : plotBottom + 22}
      textAnchor={renderType === "bar" ? "end" : lineEndpoint ? ci === 0 ? "start" : "end" : "middle"}
      fontSize={12} fontWeight={600} fill={secondary}>{fitChartName(category.label, categoryWidth, 12, category.sourceIndex)}</text>);
    for (const [si, item] of series.entries()) {
      const number = item.values[ci], key = `${ci}-${si}`;
      const attrs = { "data-chart-series-index": item.sourceIndex, "data-chart-category-index": category.sourceIndex, "data-chart-value": number };
      if (renderType === "bar") {
        const width = Math.abs(number) / (domain!.max - domain!.min) * plotWidth;
        const x = number < 0 ? zeroX - width : zeroX, y = plotTop + ci * band + gap / 2 + si * step;
        marks.push(<rect key={key} {...attrs} data-chart-mark="bar" x={x} y={y} width={width} height={thickness}
          rx={Math.min(3, width / 2, thickness / 2)} fill={color(item.sourceIndex)} />);
        if (showValues && step >= 16) putLabel(key, value(number), number < 0 ? x - 7 : x + width + 7, y + thickness / 2 + 4, number < 0 ? "end" : "start");
      } else if (renderType === "col") {
        const height = Math.abs(number) / (domain!.max - domain!.min) * plotHeight;
        const x = left + ci * band + gap / 2 + si * step, y = number < 0 ? zeroY : zeroY - height;
        marks.push(<rect key={key} {...attrs} data-chart-mark="col" x={x} y={y} width={thickness} height={height}
          rx={Math.min(3, height / 2, thickness / 2)} fill={color(item.sourceIndex)} />);
        if (showValues) putLabel(key, value(number), x + thickness / 2, number < 0 ? y + height + 16 : y - 9, "middle");
      } else {
        const x = categoryX, y = toY(number);
        marks.push(<circle key={key} {...attrs} data-chart-mark="point" cx={x} cy={y} r={4} fill={color(item.sourceIndex)} stroke={surface} strokeWidth={1.5} />);
        if (showValues) putLabel(key, value(number), x, number < 0 ? y + 18 : y - 11, ci === 0 ? "start" : ci === categories.length - 1 ? "end" : "middle");
      }
    }
  }
  const linePaths = renderType === "line" ? series.map(item => {
    const points = item.values.map((number, index) => `${left + (categories.length === 1 ? plotWidth / 2 : index / (categories.length - 1) * plotWidth)},${toY(number)}`);
    const base = Math.max(plotTop, Math.min(plotBottom, zeroY));
    return <g key={item.sourceIndex}>
      {series.length === 1 && points.length > 1 && <path d={`M ${left} ${base} L ${points.join(" L ")} L ${right} ${base} Z`} fill={color(item.sourceIndex)} fillOpacity={0.07} />}
      <polyline data-chart-line-series={item.sourceIndex} points={points.join(" ")} fill="none" stroke={color(item.sourceIndex)}
        strokeWidth={2.5} strokeDasharray={[undefined, "7 3", "2 3", "8 3 2 3", "12 4", "4 4"][item.sourceIndex % 6]} />
    </g>;
  }) : null;
  return frame(<>{furniture}
    <rect data-chart-plot="true" x={left} y={plotTop} width={plotWidth} height={plotHeight} fill="none" />
    {ticks.map((tick, index) => <g key={index}>
      <line x1={renderType === "bar" ? toX(tick) : left} x2={renderType === "bar" ? toX(tick) : right}
        y1={renderType === "bar" ? plotTop : toY(tick)} y2={renderType === "bar" ? plotBottom : toY(tick)} stroke={grid} strokeDasharray="3 4" />
      <text data-chart-label="tick" x={renderType === "bar" ? toX(tick) : left - 12} y={renderType === "bar" ? plotBottom + 21 : toY(tick) + 4}
        textAnchor={renderType === "bar" ? "middle" : "end"} fontSize={12} fill={muted} style={numericStyle}>{formatPitchChartTick(tick, format)}</text>
    </g>)}
    <line data-chart-zero-baseline="true" x1={renderType === "bar" ? zeroX : left} x2={renderType === "bar" ? zeroX : right}
      y1={renderType === "bar" ? plotTop : zeroY} y2={renderType === "bar" ? plotBottom : zeroY} stroke={axis} strokeWidth={1.2} />
    {linePaths}{marks}{categoryLabels}{labels}
  </>);
};
