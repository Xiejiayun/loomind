import { Image as ImageIcon, Palette, Pencil, RotateCcw } from "lucide-react";
import {
  getPalette, getPaletteLabel, getSkeleton, getSkeletonInfo, getThemePalette, normalizeHexColor, PALETTE_LIST, SKELETON_LIST,
  type MindmapThemeConfig, type PaletteId, type SkeletonId,
} from "@loomind/core";
import { useEditorI18n } from "../i18n.js";

function ColorWell({ color, label, onChange }: { color: string; label: string; onChange: (color: string) => void }) {
  return (
    <label className="lm-studio-color" title={`${label} · ${color.slice(0, 7)}`} style={{ backgroundColor: color }}>
      <input type="color" aria-label={label} value={color.slice(0, 7)} onChange={event => onChange(normalizeHexColor(event.target.value))} />
    </label>
  );
}

export function ThemeMixer({ theme, appearance, onChange }: {
  theme: MindmapThemeConfig;
  appearance?: "dark" | "light";
  onChange: (patch: Partial<MindmapThemeConfig>) => void;
}) {
  const { locale, t } = useEditorI18n();
  const text = t.format.studio;
  const palette = getThemePalette(theme, appearance);
  const options = [
    { key: "rainbowBranches", label: t.format.rainbowBranches, Icon: Palette },
    { key: "handdrawn", label: t.format.handdrawn, Icon: Pencil },
    { key: "showIllustrations", label: t.format.showIllustrations, Icon: ImageIcon },
  ] as const;

  return (
    <div className="lm-studio-mixer">
      <label>{t.format.skeleton}
        <select value={theme.skeletonId} onChange={event => onChange({ skeletonId: event.target.value as SkeletonId })}>
          {SKELETON_LIST.map(({ id }) => <option key={id} value={id}>{getSkeletonInfo(id, locale).name}</option>)}
        </select>
      </label>
      <div>
        <label className="grid gap-1.5">{t.format.palette}
          <select value={theme.paletteId} onChange={event => onChange({ paletteId: event.target.value as PaletteId })}>
            {PALETTE_LIST.map(({ id }) => <option key={id} value={id}>{getPaletteLabel(id, locale)}</option>)}
          </select>
        </label>
        <div className="lm-studio-swatches" role="group" aria-label={t.format.palette}>
          {PALETTE_LIST.map(({ id }) => {
            const colors = getPalette(id, appearance);
            const name = getPaletteLabel(id, locale);
            return (
              <button key={id} type="button" title={name} aria-label={name} style={{ backgroundColor: colors.canvasBg }}
                aria-pressed={theme.paletteId === id && !theme.canvasColor && !theme.branchColors} onClick={() => onChange({ paletteId: id })}>
                {colors.branches.slice(0, 4).map((color, index) => <span key={index} style={{ backgroundColor: color }} />)}
              </button>
            );
          })}
        </div>
      </div>
      <div className="lm-studio-paints">
        <div className="flex items-center gap-2">
          <span className="flex-1">{text.background}</span>
          <code>{palette.canvasBg.slice(0, 7)}</code>
          <ColorWell color={palette.canvasBg} label={text.background} onChange={canvasColor => onChange({ canvasColor })} />
        </div>
        <div className="mt-4 mb-2 flex items-center justify-between gap-2">
          {text.branch}
          <button type="button" className="inline-flex items-center gap-1.5 text-[var(--lm-text-secondary)] disabled:opacity-45"
            disabled={!theme.branchColors && !theme.canvasColor} onClick={() => onChange({ paletteId: theme.paletteId })}>
            <RotateCcw size={13} /> {text.resetColors}
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {palette.branches.map((color, index) => (theme.rainbowBranches || index === 0) && (
            <ColorWell key={index} color={color} label={`${text.branch} ${index + 1}`}
              onChange={next => onChange({ branchColors: palette.branches.map((value, slot) => slot === index ? next : value) })} />
          ))}
        </div>
      </div>
      <div>
        {options.map(({ key, label, Icon }) => {
          if (key === "showIllustrations" && !getSkeleton(theme.skeletonId).illustrations) return null;
          const checked = theme[key] !== false;
          return (
            <button key={key} role="switch" type="button" aria-checked={checked} className="lm-studio-switch"
              onClick={() => onChange({ [key]: !checked })}>
              <Icon size={15} /><span className="flex-1 text-left">{label}</span><span aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
