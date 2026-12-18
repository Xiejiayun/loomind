import type { MindmapThemeConfig, MindmapTopic, TopicThemeRole } from "../model/document.js";
import type { SkeletonSpec } from "./tokens.js";

const branchArt = ["calendar", "coffee", "plane", "satchel", "camera", "sprout"] as const;
export type ThemeIllustrationId = "sketchbook" | (typeof branchArt)[number];

export function resolveIllustration(
  skeleton: SkeletonSpec,
  theme: MindmapThemeConfig,
  topic: MindmapTopic,
  role: TopicThemeRole,
  branchIndex: number,
): ThemeIllustrationId | undefined {
  if (!skeleton.illustrations || theme.showIllustrations === false || topic.image || topic.stickerId) return;
  if (role === "centralTopic") return "sketchbook";
  if (role === "mainTopic") return branchArt[branchIndex % branchArt.length];
}

const sparkles = '<path fill="#F6A01C" d="M54 3q.5 5 5 6-4.5 1-5 6-.5-5-5-6 4.5-1 5-6ZM7 17q.4 3.2 3.5 4Q7.4 22 7 25q-.4-3-3.5-4Q6.6 20 7 17Z"/>';
const shadow = '<ellipse cx="32" cy="45" rx="22" ry="2.6" fill="#AC5429" opacity=".16"/>';

const art: Record<ThemeIllustrationId, string> = {
  sketchbook: `<ellipse cx="71" cy="87" rx="60" ry="5" fill="#AD6137" opacity=".16"/>
    <path fill="#F6A01C" d="M25 7q1 8 8 9-7 2-8 10-1-8-8-10 7-1 8-9Zm89-3q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7Zm20 27q.5 5 5 6-4.5 1-5 6-.5-5-5-6 4.5-1 5-6ZM7 39q.5 4 4 5-3.5 1-4 5-.5-4-4-5 3.5-1 4-5Z"/>
    <g stroke="#E7882E" stroke-width="2" stroke-linecap="round"><path d="M62 16l-4-8m12 6V3m8 13 5-9"/></g>
    <path fill="#2B7563" d="M31 77Q9 75 2 62q16-2 25 10Q12 57 15 41q13 5 15 24-2-17 9-25 4 22-8 37Zm83 0q17-19 27-17-5 16-27 17Zm1-6q3-20 19-25-2 16-19 25Z"/>
    <path fill="#79AA66" d="M28 77Q8 76 4 82q13 5 24-5Zm89 1q16-6 24 0-9 7-24 0Z"/>
    <path fill="#903932" d="M22 33q27-6 49 2 27-10 52-3l9 50q-27-3-51 7-9 5-18 0-23-9-51-6Z"/>
    <path fill="#DB5940" d="M21 30q28-7 50 2 22-10 52-3l8 50q-26-3-50 7-9 5-18 0-20-8-50-6Z"/>
    <path fill="#D8A766" d="M25 31q26-5 46 4 26-11 48-5l7 47q-31-2-55 9-22-10-53-8Z"/>
    <path fill="#FFEDBD" d="M26 27q24-7 45 4 23-11 47-5l7 48q-31-3-54 10-23-11-52-9Z"/>
    <path fill="#FFFCED" d="M29 24q22-9 42 5l.5 53Q51 68 21 72Z"/>
    <path fill="#FFF6DA" d="M71 29q19-13 45-6l6 48q-29-2-50.5 11Z"/>
    <path fill="#EDD19A" d="M71 29q4-3 8-4l-7 57-4-55Z"/>
    <path fill="none" stroke="#DCBC87" stroke-width="1.3" stroke-linecap="round" d="M78 46q13-7 31-6M78 53q13-7 30-6M78 60q13-7 26-6M78 67q8-5 18-6M26 66q21-3 37 5"/>
    <path fill="#DC5F47" d="M80 31q11-5 21-5l1 8q-10 0-22 5Z"/>
    <g transform="rotate(-11 46 38)">
      <rect x="27" y="19" width="39" height="44" rx="2" fill="#B9885A" opacity=".23"/>
      <rect x="25" y="17" width="39" height="44" rx="2" fill="#FFF"/>
      <path fill="#85CEDD" d="M28 20h33v33H28z"/><circle cx="52" cy="28" r="5.2" fill="#FFCD5A"/>
      <path fill="#317E77" d="M28 40l11-14 13 16 9-9v20H28Z"/><path fill="#FFF6D7" d="M34 32l5-6 6 7-5-2-2 2Z"/>
      <path fill="#91BB63" d="M28 42q21 1 33-6v17H28Z"/><path fill="#3C96AA" d="M28 46h33v7H28Z"/>
      <path stroke="#FFF9D9" stroke-width="1.4" stroke-linecap="round" d="M31 49h10m8 1h6"/>
      <path fill="#F2B448" opacity=".84" d="M36 14h18l-1 2 1 2-1 3H36l1-3-1-2Z"/>
    </g>
    <path fill="#BF392F" d="M61 73q7 3 11 7l-2 19-6-6-7 3Z"/><path fill="#EF6745" d="M61 73l6 3-4 17-6 3Z"/>
    <g transform="rotate(31 111 45)">
      <path fill="#E6A05C" d="M106 66h10l-5 14Z"/><path fill="#234557" d="M109 75h4l-2 5Z"/>
      <rect x="106" y="13" width="10" height="54" rx="2" fill="#E98322"/>
      <path fill="#FFCB46" d="M106 21h6v46h-6Z"/><path fill="#FFEC96" d="M107 23h2v42h-2Z"/>
      <rect x="106" y="10" width="10" height="10" rx="3" fill="#F38175"/><path fill="#294D5A" d="M106 17h10v6h-10Z"/>
    </g>
    <g fill="#E3503A"><circle cx="15" cy="60" r="4"/><circle cx="9" cy="56" r="3"/><circle cx="130" cy="64" r="4"/><circle cx="136" cy="59" r="3"/></g>`,
  calendar: `${shadow}${sparkles}<g transform="rotate(-8 32 26)">
    <rect x="12" y="10" width="40" height="33" rx="5" fill="#C34735"/>
    <rect x="11" y="9" width="40" height="32" rx="5" fill="#FFFDF4"/>
    <path fill="#EF6044" d="M11 18v-5q0-4 5-4h30q5 0 5 4v5Z"/>
    <path stroke="#234858" stroke-width="4" stroke-linecap="round" d="M20 6v7m21-7v7"/>
    <path fill="#FFE4A4" d="M11 36q16 5 40-1v2q0 4-5 4H16q-5 0-5-5Z"/>
    <path fill="none" stroke="#278572" stroke-width="4.1" stroke-linecap="round" stroke-linejoin="round" d="M23 28l5 5 11-10"/></g>`,
  coffee: `${shadow}${sparkles}<path fill="#225D64" d="M6 37q21-5 50 0-1 7-25 7T6 37Z"/>
    <ellipse cx="31" cy="37" rx="25" ry="4" fill="#58A291"/>
    <path d="M42 21q17-5 11 7-3 5-12 4" fill="none" stroke="#B64430" stroke-width="4"/>
    <path fill="#BD412E" d="M11 18h35q0 22-17 22-17 0-18-22Z"/>
    <path fill="#F16B40" d="M11 18h29q0 20-13 20-14 0-16-20Z"/>
    <ellipse cx="28.5" cy="18" rx="17.5" ry="5" fill="#FFF2CB"/><ellipse cx="28.5" cy="19" rx="14" ry="3.5" fill="#713F2B"/>
    <path fill="#FFF6DF" d="M27 34q-10-6-5-9 3-1 5 2 3-4 6-1 2 3-6 8Z"/>
    <path stroke="#DD9854" d="M25 16c-6-6 7-5 2-12m5 12c-3-4 5-5 3-9" stroke-width="2" fill="none" stroke-linecap="round"/>`,
  plane: `${shadow}<path stroke="#4786A5" stroke-width="1.6" stroke-dasharray="2.5 3" stroke-linecap="round" fill="none" d="M3 26C0 38 19 45 18 35c-1-6-11 2-3 6q5 4 13-3"/>
    <path fill="#497BA0" d="M5 18 59 6 28 42l-5-15Z"/><path fill="#FFFDF3" d="M5 18 59 6 22 26Z"/>
    <path fill="#80BFDA" d="M22 26 59 6 28 33v9Z"/><path fill="#DE563C" d="M28 42v-9l13-4Z"/>
    <path fill="#F8754B" d="M28 30 59 6 50 40Z"/><path fill="#FFAE57" d="m33 32 22-20-17 22Z"/>
    <path fill="#EE9821" d="M17 2q1 5 5 6-4 1-5 6-1-5-5-6 4-1 5-6Zm40 27q1-3 3-3-3-1-3-4-1 3-4 4 3 0 4 3Z"/>`,
  satchel: `${shadow}${sparkles}<g transform="rotate(-8 32 26)">
    <rect x="24" y="6" width="16" height="12" rx="4" stroke="#90432B" stroke-width="4" fill="none"/>
    <rect x="10" y="12" width="45" height="31" rx="5" fill="#833D2A"/>
    <rect x="10" y="12" width="41" height="30" rx="5" fill="#B3552D"/>
    <path fill="#DE6334" d="M10 16q0-4 5-4h34q6 0 6 4v8q-24 10-45 0Z"/>
    <path fill="#F68C4F" d="M11 17q1-5 6-5h31q5 0 6 4Z"/>
    <path fill="none" stroke="#7F3929" stroke-width="3.4" d="M18 16v24m27-24v24"/>
    <rect x="27" y="25" width="10" height="9" rx="2" fill="#FFC54E"/><path stroke="#FFF0AD" stroke-width="2" d="M29 27h6"/>
    <circle cx="32" cy="30" r="1.4" fill="#8F472B"/></g>`,
  camera: `${shadow}${sparkles}<g transform="rotate(6 32 26)">
    <path fill="#214955" d="M22 14l3-7h15l4 7Z"/><rect x="12" y="10" width="9" height="5" rx="2" fill="#F77143"/>
    <rect x="8" y="13" width="48" height="29" rx="5" fill="#204958"/><rect x="8" y="13" width="47" height="25" rx="4" fill="#328779"/>
    <path fill="#FFC044" d="M8 22v-5q0-4 5-4h37q5 0 5 4v5Z"/><rect x="44" y="16" width="7" height="4" rx="1" fill="#FFF9D7"/>
    <circle cx="31" cy="27" r="12" fill="#FFEBB9"/><circle cx="31" cy="27" r="9.3" fill="#1B4157"/>
    <circle cx="31" cy="27" r="6" fill="#4984A1"/><circle cx="28.5" cy="24" r="2.6" fill="#CBE8E8"/>
    <circle cx="15" cy="27" r="2" fill="#F9A04A"/></g>`,
  sprout: `${shadow}${sparkles}<path fill="none" stroke="#206856" stroke-width="2.8" d="M31 33q2-13 13-19M31 31Q28 19 16 13M32 29q-3-11 0-20"/>
    <path fill="#2E9472" d="M29 23Q10 25 10 8q16-1 19 15Z"/><path fill="#73B369" d="M10 8q16-1 19 15Z"/>
    <path fill="#277E65" d="M35 23Q35 8 51 10q-1 14-16 13Z"/><path fill="#74B878" d="M35 23Q35 8 51 10Z"/>
    <path fill="#F6A327" d="M32 17Q23 8 33 1q8 10-1 16Z"/>
    <path fill="#C54731" d="M19 29h26l-4 13q-10 4-18 0Z"/><path fill="#F77647" d="M19 29h19l-2 14q-8 1-13-1Z"/>
    <rect x="17" y="26" width="30" height="6" rx="2.5" fill="#FC9A54"/><path stroke="#FFD18B" stroke-width="2" stroke-linecap="round" d="M21 28h13"/>`,
};

export function getThemeIllustration(id: ThemeIllustrationId) {
  const width = id === "sketchbook" ? 144 : 64;
  const height = id === "sketchbook" ? 100 : 50;
  return { width, height, body: art[id] };
}

const sources = new Map<ThemeIllustrationId, string>();

export function themeIllustrationSrc(id: ThemeIllustrationId): string {
  const cached = sources.get(id);
  if (cached) return cached;
  const { width, height, body } = getThemeIllustration(id);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  const src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  sources.set(id, src);
  return src;
}
