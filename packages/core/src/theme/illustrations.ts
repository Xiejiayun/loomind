import { blockSize } from "../generated/illustrations/metadata.js";
import { fluentIds } from "../generated/illustrations/ids.js";
import type { FluentIllustrationId, JournalIllustrationId, MindmapThemeConfig, MindmapTopic, ThemeIllustrationId, TopicThemeRole } from "../model/document.js";
import { decodeIllustrationBlock, isFluentIllustration } from "./illustration-data.js";
import { suggestIllustration } from "./illustration-library.js";
import { readIllustrationBlock } from "./illustration-source.js";
import type { SkeletonSpec } from "./tokens.js";

export type { ThemeIllustrationId } from "../model/document.js";

const largeArtwork = new Set<ThemeIllustrationId>(["sketchbook", "summit", "saturn"]);

export function resolveIllustration(
  skeleton: SkeletonSpec,
  theme: MindmapThemeConfig,
  topic: MindmapTopic,
  role: TopicThemeRole,
  branchIndex: number,
): ThemeIllustrationId | undefined {
  if (!skeleton.illustrations || theme.showIllustrations === false || topic.image || topic.stickerId) return;
  if (role !== "centralTopic" && role !== "mainTopic") return;
  if (topic.illustrationId === "none") return;
  return topic.illustrationId ?? suggestIllustration(topic, role === "centralTopic" ? undefined : branchIndex);
}

const sparkles = '<path fill="#F6A01C" d="M54 3q.5 5 5 6-4.5 1-5 6-.5-5-5-6 4.5-1 5-6ZM7 17q.4 3.2 3.5 4Q7.4 22 7 25q-.4-3-3.5-4Q6.6 20 7 17Z"/>';
const shadow = '<ellipse cx="32" cy="45" rx="22" ry="2.6" fill="#AC5429" opacity=".16"/>';
const meadow = '<ellipse cx="32" cy="43" rx="27" ry="4" fill="#85AC75" opacity=".4"/>';
const pine = '<path fill="#165044" d="M0 0l-6 13h3l-6 11h6l-8 12H11L3 24h6L3 13h3Z"/><path fill="#327761" d="M0 0l-6 13h3l-6 11h6l-8 12H0Z"/>';
const stars = '<path fill="#FBC275" d="M10 5q.5 6 5 7-4.5 1-5 7-.5-6-5-7 4.5-1 5-7 M54 26q.5 5 4 6-3.5 1-4 6-.5-5-4-6 3.5-1 4-6"/><circle cx="51" cy="7" r="1.7" fill="#9EABFF"/><circle cx="12" cy="37" r="1.5" fill="#72DCD9"/>';

const art: Record<JournalIllustrationId, string> = {
  target: `${shadow}${sparkles}<path stroke="#763F32" stroke-width="4" stroke-linecap="round" d="m21 33-4 10m19-10 5 10"/>
    <circle cx="28" cy="24" r="19" fill="#CC482C"/><circle cx="30" cy="23" r="18" fill="#FF8057"/>
    <circle cx="30" cy="23" r="12" fill="#FFFAE6"/><circle cx="30" cy="23" r="6" fill="#E94E32"/>
    <path stroke="#353E58" stroke-linecap="round" stroke-width="2.5" d="M30 23 53 8"/>
    <path fill="#118E86" d="m43 14 2-8 9-5-1 7 7 2-10 6Z"/><path fill="#6AD6BB" d="m43 14 2-8 9-5-1 7Z"/>`,
  bulb: `${shadow}<g fill="none" stroke="#F39822" stroke-width="2.8" stroke-linecap="round">
    <path d="M9 23H4m9-11-4-3m11 24-5 4m40-14h5m-8-11 4-3m-12 24 5 4"/></g>
    <path fill="#FFAB2D" d="M24 33C24 28 16 26 16 17a16 16 0 1 1 32 0c0 9-8 11-8 16Z"/>
    <circle cx="30" cy="16" r="13" fill="#FFDD6A"/><path fill="none" stroke="#FFF9D5" stroke-width="3.5" stroke-linecap="round" d="M22 15q1-7 9-8"/>
    <path d="m29 34-3-14 6 4 6-4-3 14" fill="none" stroke="#CB651A" stroke-width="2" stroke-linejoin="round"/>
    <rect x="24" y="32" width="16" height="11" rx="4" fill="#347F82"/><path fill="#235367" d="M27 42q5 9 10 0"/>
    <path stroke="#92EBCA" stroke-width="2" stroke-linecap="round" d="m24 36 16-2m-16 6 16-2"/>`,
  checklist: `${shadow}${sparkles}<g transform="rotate(-8 32 24)">
    <rect x="14" y="5" width="36" height="40" rx="4" fill="#9D4D2D"/><rect x="13" y="4" width="36" height="39" rx="4" fill="#EC8950"/>
    <rect x="17" y="8" width="28" height="32" rx="2" fill="#FFF6D9"/><path stroke="#DDA967" stroke-width="2" stroke-linecap="round" d="M29 18h11m-11 7h10m-10 7h8"/>
    <path stroke="#159785" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none" d="m20 17 2 2 4-5m-6 10 2 2 4-5m-6 10 2 2 4-5"/>
    <path fill="#285764" d="M23 11V6q0-2 4-2 4-8 8 0 4 0 4 2v5Z"/><circle cx="31" cy="5" r="1.5" fill="#96DBC6"/></g>`,
  chart: `${shadow}<path fill="#27766B" d="M8 29h10v12H8Zm15-8h10v20H23Zm15-8h10v28H38Z"/>
    <path fill="#FFBC42" d="M8 28h8v13H8Z"/><path fill="#F57E58" d="M23 20h8v21h-8Z"/><path fill="#39B49D" d="M38 12h8v29h-8Z"/>
    <path stroke="#355672" stroke-linecap="round" stroke-width="3" d="M6 42h48"/>
    <path fill="none" stroke="#ED6538" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" d="m7 22 12-12 10 4L50 3l-8-1m8 1-3 6"/>
    <path fill="#FFBD35" d="M55 14q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7Z"/>`,
  coins: `${shadow}${sparkles}<path fill="#D87923" d="M10 19h28v20q-14 9-28 0Z"/>
    <path fill="none" stroke="#FFBD39" stroke-width="4" d="M12 20v18m5-18v20m7-19v20m6-21v20"/>
    <path fill="none" stroke="#CD6828" stroke-width="1.8" d="M10 25q14 8 28 0M10 32q14 8 28 0"/>
    <ellipse cx="24" cy="19" rx="14" ry="5" fill="#FFE376"/><ellipse cx="24" cy="19" rx="9" ry="2.4" fill="#F8A12E"/>
    <circle cx="44" cy="31" r="14" fill="#C46121"/><circle cx="42" cy="30" r="14" fill="#FFDC64"/><circle cx="42" cy="30" r="10.5" fill="#FFAE27"/>
    <path fill="#FFF0AC" d="m42 21 2 6 6 3-6 2-2 7-2-7-6-2 6-3Z"/>`,
  team: `${shadow}<path fill="#F5B446" d="M2 37q0-13 13-13t14 13q-13 5-27 0Z"/>
    <path fill="#FC8765" d="M35 37q0-13 14-13t13 13q-14 5-27 0Z"/>
    <circle cx="15" cy="18" r="8" fill="#AF623B"/><path fill="#463B4C" d="M7 20Q3 8 15 8q10 0 8 11l-6-5-7 3Z"/>
    <circle cx="49" cy="18" r="8" fill="#F6B685"/><path fill="#A74930" d="M40 19q-1-11 9-11t9 16h-4v-7l-8-4Z"/>
    <path fill="#218C83" d="M16 43q0-18 16-18t16 18q-16 5-32 0Z"/>
    <path fill="#C0F2D6" d="m24 26 8 9 8-9-8-3Z"/><circle cx="32" cy="16" r="10" fill="#F29960"/>
    <path fill="#34415B" d="M22 18Q17 3 31 3q14-3 11 14l-6-7-10 4Z"/><path d="M29 20q3 3 6 0" stroke="#923C34" stroke-width="1.5" fill="none" stroke-linecap="round"/>`,
  laptop: `${shadow}${sparkles}<rect x="9" y="7" width="46" height="31" rx="4" fill="#333B5A"/>
    <rect x="12" y="10" width="40" height="25" rx="2" fill="#4FB3B1"/><path fill="#8AD7C8" d="M12 12q0-2 2-2h25L20 35h-8Z"/>
    <path stroke="#FCFCDD" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none" d="m24 18-5 4 5 4m16-8 5 4-5 4M34 15l-5 14"/>
    <path fill="#56648B" d="M3 38h58q-2 6-7 6H10q-5 0-7-6Z"/><path fill="#B7CDE0" d="M3 37h58v3H3Z"/><path fill="#6B7F9D" d="M25 37h14l-2 3H27Z"/>`,
  book: `${shadow}${sparkles}<path fill="#A44939" d="M4 13Q17 9 32 16q13-7 28-3v29q-14-4-28 2Q20 38 4 42Z"/>
    <path fill="#FFC86A" d="M6 10q14-3 26 4 13-7 26-4v29q-14-4-26 3-13-7-26-3Z"/>
    <path fill="#FFF8E2" d="M9 7q15-2 23 6v27q-10-7-23-5Zm23 6q11-8 23-6v28q-13-2-23 5Z"/>
    <path fill="none" stroke="#DAAE7A" stroke-width="1.8" stroke-linecap="round" d="M32 14v25M14 15q7-1 13 3m-13 3q7-1 13 3m-13 3q7-1 10 2m13-11q6-4 13-3m-13 9q6-4 13-3m-13 9q6-4 13-3"/>
    <path fill="#148E7E" d="m42 8 6-2v17l-3-2-3 4Z"/>`,
  palette: `${shadow}<path fill="#AD5D34" d="M52 13c-10-15-41-6-45 14-3 15 19 23 25 14 4-5-3-7 3-10s11 7 18-1q7-8-1-17Z"/>
    <path fill="#FFCF7B" d="M52 11c-10-15-41-6-45 14-3 15 19 23 25 14 4-5-3-7 3-10s11 7 18-1q7-8-1-17Z"/>
    <ellipse cx="24" cy="33" rx="4" ry="3.5" fill="#A25330"/><circle cx="16" cy="23" r="4.5" fill="#F16549"/><circle cx="25" cy="14" r="4.5" fill="#13978B"/>
    <circle cx="37" cy="11" r="4.5" fill="#6574CE"/><circle cx="47" cy="17" r="4.5" fill="#FA8E26"/>
    <path fill="#344564" d="M35 36Q54 11 61 5q2 5-21 34Z"/><path fill="#F8F2D4" d="m39 30 6 4-6 7-6-4Z"/><path fill="#1E9F9B" d="M39 40q-1 8-17 6c7-1 7-13 14-9Z"/>`,
  music: `${shadow}${sparkles}<g transform="rotate(-7 32 25)">
    <path fill="#485490" d="M21 10 49 6v30h-5V16l-18 3v20h-5Z"/><path fill="#9672D7" d="M21 9 49 5v8l-28 5Z"/>
    <ellipse cx="18" cy="38" rx="8" ry="6" fill="#DC5341"/><ellipse cx="41" cy="35" rx="8" ry="6" fill="#167B79"/>
    <ellipse cx="17" cy="36" rx="7" ry="5" fill="#FF8C66"/><ellipse cx="40" cy="33" rx="7" ry="5" fill="#38BB9B"/></g>
    <path d="M8 29c6-4 5-11 2-15m4 15q3-4 3-9" fill="none" stroke="#FFB845" stroke-width="2.5" stroke-linecap="round"/>`,
  heart: `${shadow}${sparkles}<path fill="#C43843" d="M32 45C30 44 8 30 9 17 10 3 26 4 32 14 40 3 56 6 55 20q-1 12-23 25Z"/>
    <path fill="#FC796B" d="M31 41C29 40 7 26 9 15 11 2 25 1 32 12 41-1 56 6 53 18q-3 12-22 23Z"/>
    <path stroke="#FFD8B1" stroke-width="3.5" stroke-linecap="round" fill="none" d="M15 17q0-7 7-7"/>
    <path stroke="#FFFBDD" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" fill="none" d="M17 25h8l4-7 5 12 3-5h10"/>`,
  clock: `${shadow}<path stroke="#943A33" stroke-width="4" stroke-linecap="round" d="m21 36-5 7m27-7 5 7"/>
    <path fill="#FEB849" d="M6 14Q10-3 24 5Zm52 0Q54-3 40 5Z"/><path fill="#9D4830" d="M29 3h6v6h-6Z"/>
    <circle cx="32" cy="25" r="19" fill="#C84E36"/><circle cx="32" cy="24" r="19" fill="#F77F55"/><circle cx="32" cy="24" r="15" fill="#FFF6DA"/>
    <path stroke="#E7A55F" stroke-linecap="round" stroke-width="2" d="M32 11v2m0 22v2M19 24h2m22 0h2"/>
    <path stroke="#295A62" stroke-width="3" stroke-linecap="round" d="M32 16v8l7 5" fill="none"/><circle cx="32" cy="24" r="2.8" fill="#1F8B7D"/>`,
  tools: `${shadow}${sparkles}<path fill="#54638B" d="m15 12 33 30q3 3 6-1l1-2-34-32Z"/>
    <path fill="#C45035" d="m32 31 10-10 15 15q2 8-9 8Z"/><path stroke="#FD9358" stroke-linecap="round" stroke-width="3" d="m42 27 11 11"/>
    <path fill="#4AA799" d="M39 6Q43 2 50 4l-7 7 5 6 8-7q2 13-12 14L24 42q-6 6-11 1-4-5 2-10l21-17q-2-6 3-10Z"/>
    <path stroke="#247176" stroke-width="3" stroke-linecap="round" d="m25 33 15-13"/><circle cx="18" cy="38" r="3" fill="#FEE8AE"/>
    <path fill="#FEAE3C" d="m9 6 4-4 10 6-7 8Z"/>`,
  search: `${shadow}${sparkles}<path stroke="#384A6A" stroke-width="7" stroke-linecap="round" d="m37 28 15 13"/>
    <path stroke="#FA8853" stroke-width="9" stroke-linecap="round" d="m43 35 9 7"/>
    <circle cx="27" cy="20" r="18" fill="#26647A"/><circle cx="27" cy="19" r="17" fill="#32B49F"/><circle cx="27" cy="19" r="13" fill="#BAEAE4"/>
    <path fill="none" stroke="#FFFDEA" stroke-width="3" stroke-linecap="round" d="M18 19q0-8 9-9"/>
    <path fill="#1F8279" d="M30 16q0 6 6 7-6 0-6 6-1-6-6-6 5-1 6-7Z"/>`,
  medal: `${shadow}${sparkles}<path fill="#B23942" d="m13 3 10 18 12 1L25 3Z"/><path fill="#F06E52" d="M38 3 27 21l12 1L51 3Z"/>
    <path stroke="#FFE2A4" stroke-width="2" d="m19 3 10 17M45 3 33 21"/>
    <circle cx="32" cy="31" r="15" fill="#C96424"/><circle cx="32" cy="29" r="15" fill="#FFE080"/><circle cx="32" cy="29" r="11.5" fill="#FCAB2F"/>
    <path fill="#FFF6BE" d="m32 20 3 6 6 1-5 5 1 6-5-3-6 3 1-6-5-5 7-1Z"/>`,
  summit: `<circle cx="72" cy="49" r="46" fill="#FFDC9A"/>
    <circle cx="91" cy="29" r="15" fill="#F7824E"/>
    <path fill="#FFFAE5" d="M16 32h45q-3-6-11-5c-2-9-18-10-19 0q-10-2-15 5m62 2h49q-4-7-15-4c-3-6-13-5-16 1q-12-2-18 3"/>
    <path fill="none" stroke="#285B51" stroke-width="1.7" stroke-linecap="round" d="M25 13q5 0 7 4 3-5 8-5m9 2q3 0 5 3 2-4 6-4"/>
    <path fill="#81B6A5" d="M5 68 44 35l12 9 13-10 12 14 24-9 33 31Z"/>
    <path fill="#398372" d="m18 68 29-24 8 7 20-30 36 48Z"/>
    <path fill="#246353" d="M75 21 69 48l-8 10 1 10h49Z"/>
    <path fill="#FFFBE7" d="m60 44 15-23 19 25-13-7 1 9-9-12-6 8v-5ZM35 46l9-11 12 9-9-2-3 4-1-5Z"/>
    <path fill="#68935B" d="M7 55q27-3 60 15 42-22 73-16l-9 20H12Z"/>
    <path fill="#81C6BE" d="M14 67h116Q74 92 14 67Z"/><path fill="#42998D" d="M15 70h114L92 95H50Z"/>
    <path stroke="#FFF4C7" stroke-width="1.8" stroke-linecap="round" d="M64 71h17m-9 5h21m-40 5h22m-9 6h11m10-6h6M45 74h9"/>
    <path fill="#174F42" d="M2 78q17-12 58 9l13 8H21Q6 90 2 78Zm140-6q-24-2-60 23h36q18-5 24-23Z"/>
    <g transform="translate(19 33) scale(1.25)">${pine}</g><g transform="translate(36 50) scale(.87)">${pine}</g>
    <g transform="translate(121 36) scale(1.18)">${pine}</g><g transform="translate(135 55) scale(.64)">${pine}</g>
    <path fill="#95B95D" d="M4 80q31-4 64 15H22Zm82 15q34-14 53-13l-19 13Z"/>
    <path fill="#E6693E" d="M27 93 39 75l12 18Z"/><path fill="#FFBC52" d="m39 75 11 2 13 16H51Z"/>
    <path fill="#143E39" d="m34 93 5-10 5 10Z"/><path stroke="#FFF0AF" stroke-width="1.6" d="m44 80 7 10"/>`,
  compass: `${meadow}<circle cx="32" cy="7" r="4.5" fill="none" stroke="#A46A2B" stroke-width="3"/>
    <circle cx="32" cy="27" r="20" fill="#A96C27"/><circle cx="32" cy="25" r="20" fill="#F5B84E"/>
    <circle cx="32" cy="25" r="16" fill="#FEFADD" stroke="#1F645A" stroke-width="2"/>
    <path stroke="#45806A" stroke-width="2" d="M32 10v4m0 22v4M17 25h4m22 0h4"/>
    <path fill="#D75031" d="m43 14-6 16-10-10Z"/><path fill="#175449" d="m21 36 6-16 10 10Z"/>
    <circle cx="32" cy="25" r="3" fill="#FFDC85"/>`,
  tent: `${meadow}<circle cx="45" cy="13" r="10" fill="#FFCD68"/>
    <g transform="translate(13 6)">${pine}</g><g transform="translate(54 16) scale(.7)">${pine}</g>
    <path fill="#E05B31" d="m8 43 18-30 21 30Z"/><path fill="#F8A638" d="m26 13 16 2 18 27-15 1Z"/>
    <path fill="#163F38" d="m18 43 8-21 10 21Z"/><path fill="#FFDA80" d="m26 22-2 21H14Z"/>
    <path stroke="#873E27" stroke-linecap="round" stroke-width="2" d="m28 10-5 8m0-8 6 8"/><path stroke="#FFE099" stroke-width="2" d="m35 20 12 19"/>`,
  canoe: `<circle cx="32" cy="20" r="18" fill="#FDDA96"/><circle cx="38" cy="15" r="8" fill="#F78B55"/>
    <path fill="#63987A" d="m3 27 18-16 10 10 6-6 23 13Z"/><path fill="#FFF8DD" d="m15 17 6-6 8 8-7-3-2 3Z"/>
    <path fill="#7CC6C3" d="M2 26h60L48 42H16Z"/><path fill="#943E25" d="M5 28q27 6 54 0l-10 9H15Z"/>
    <path fill="#E16539" d="M4 27q27 4 56 0l-5 5Q31 37 9 32Z"/>
    <path stroke="#1B5248" stroke-linecap="round" stroke-width="2.6" d="M40 17 24 39"/><path fill="#ECAA36" d="m14 45 6-11 5-1 2 4-7 11Z"/>
    <path stroke="#318988" stroke-linecap="round" stroke-width="2" d="M31 40h24m-21 4h10"/>`,
  meadow: `${meadow}<path fill="none" stroke="#306854" stroke-width="2.4" stroke-linecap="round" d="M31 44q-1-13 6-28M28 43Q24 32 15 22m22 20 12-13"/>
    <path fill="#347953" d="M30 42Q11 46 6 31q16 0 24 11m6 2q5-10 22-9-8 13-22 9"/>
    <path fill="#87A541" d="M26 35q-7-11-2-23 9 8 2 23m14 0q-2-12 10-18 0 13-10 18"/>
    <path fill="#ED6B42" d="M36 8C28 0 21 11 29 14c-7 8 3 14 7 6 6 9 16 0 9-6 9-5 1-15-6-7q-1-5-3 1Z"/>
    <circle cx="37" cy="14" r="5" fill="#FFDF6E"/><circle cx="13" cy="20" r="6" fill="#EDAA24"/><circle cx="52" cy="28" r="5" fill="#F49058"/>`,
  binoculars: `${meadow}<path fill="none" stroke="#D57A38" stroke-width="3.5" d="M18 18C21-4 43-4 46 18"/>
    <path fill="#254D45" d="M16 10h12v15h8V10h12l10 26H6Z"/><path fill="#498468" d="M15 15h14v21H6Zm20 0h14l9 21H35Z"/>
    <path fill="#EFA742" d="M14 16h15v4H13Zm21 0h15l1 4H35Z"/><circle cx="32" cy="27" r="5" fill="#153C3C"/>
    <g fill="#79C1BF" stroke="#163F40" stroke-width="4"><circle cx="17" cy="35" r="11"/><circle cx="47" cy="35" r="11"/></g>
    <path fill="none" stroke="#F3FFE9" stroke-width="2.5" stroke-linecap="round" d="M11 35q1-5 6-6m24 6q1-5 6-6"/>`,
  cabin: `${meadow}<g transform="translate(52 5)">${pine}</g><g transform="translate(9 15) scale(.75)">${pine}</g>
    <path fill="#AD4D32" d="M17 11h7v14h-7Z"/><path fill="#FFD18A" d="M11 27 30 9l20 18v17H11Z"/>
    <path fill="#CA673E" d="M30 9h10l17 18H46Z"/><path fill="#934427" d="M7 27 30 6l23 21h-8L30 14 15 27Z"/>
    <path fill="#1C514B" d="M24 44V29h10v15ZM14 29h6v8h-6Zm24 0h8v8h-8Z"/>
    <circle cx="30" cy="22" r="3" fill="#E08643"/><path stroke="#FFEBC4" stroke-width="1.5" d="M42 29v8m-4-4h8"/>`,
  saturn: `<g fill="none" stroke="#8496DC" stroke-width="1.25"><ellipse cx="72" cy="50" rx="65" ry="28" transform="rotate(21 72 50)" stroke-dasharray="2 5"/><circle cx="72" cy="50" r="45" opacity=".4"/></g>
    <circle cx="21" cy="24" r="5.5" fill="#91E0DD"/><circle cx="123" cy="77" r="7.5" fill="#A99AEF"/><path fill="#7668CC" d="M128 72a7.5 7.5 0 0 1-10 11q10 0 10-11Z"/>
    <path fill="#FFDF9A" d="M46 4q1 8 7 9-6 1-7 9-1-8-7-9 6-1 7-9m60 70q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8M9 43q1 6 5 7-4 1-5 7-1-6-5-7 4-1 5-7"/>
    <g transform="rotate(-22 72 50)">
      <ellipse cx="72" cy="50" rx="70" ry="14.5" fill="none" stroke="#8C8EEA" stroke-width="1.4"/>
      <ellipse cx="72" cy="50" rx="62" ry="11.5" fill="none" stroke="#B4CBFF" stroke-width="5"/>
      <circle cx="72" cy="50" r="36" fill="#FDB56F"/>
      <path fill="#FFDB8E" d="M39 36a36 36 0 0 1 66 0q-30 7-66 0Z"/>
      <path fill="#FFEFBE" d="M46 25q22 6 45-5a36 36 0 0 0-45 5Z"/>
      <path fill="#F78270" d="M36 47q35-10 72 0v6q-36 6-72 1Z"/>
      <path fill="#ED7469" d="M37 58q30 6 70 0a36 36 0 0 1-70 0Z"/>
      <path fill="#B7588C" d="M44 73q26 7 58-3A36 36 0 0 1 44 73Z"/>
      <path fill="#773D8B" opacity=".35" d="M87 17a36 36 0 0 1-35 63c42 2 56-41 35-63Z"/>
      <path fill="none" stroke="#F1E0FF" stroke-width="5" d="M10 50c0 16 124 16 124 0"/>
      <path fill="none" stroke="#9BBEFF" stroke-width="1.5" d="M2 50c0 20 140 20 140 0"/>
    </g><circle cx="113" cy="12" r="2.6" fill="#FFAA91"/><circle cx="29" cy="88" r="2.6" fill="#8BB9FF"/>`,
  rocket: `${stars}<g transform="rotate(37 32 25)"><path fill="#FA985B" d="M25 35q1 9 7 14 6-5 7-14Z"/>
    <path fill="#FFDC85" d="M29 35h6l-3 10Z"/><path fill="#F57577" d="M32 14q-17 7-16 25l16-8 16 8q1-18-16-25Z"/>
    <path fill="#EEF2FF" d="M32 0Q18 12 25 35h14Q46 12 32 0Z"/><path fill="#B5B8EF" d="M32 0Q46 12 39 35h-8Q38 15 32 0Z"/>
    <path fill="#F57469" d="M32 0q-5 4-7 11h14q-2-7-7-11Z"/><circle cx="32" cy="21" r="5" fill="#76D9ED" stroke="#535593" stroke-width="2"/></g>`,
  moon: `${stars}<circle cx="32" cy="25" r="20" fill="#8C8AD8"/><path fill="#D2D5FF" d="M39 6a20 20 0 0 0-16 37A21 21 0 0 0 39 6Z"/>
    <path fill="#A7ADEE" d="M33 8a18 18 0 0 1 7 24Q41 14 33 8Z"/>
    <g fill="#7879C0"><circle cx="24" cy="18" r="6"/><circle cx="32" cy="33" r="4.5"/><circle cx="20" cy="29" r="2"/><circle cx="38" cy="16" r="2"/></g>
    <path fill="none" stroke="#ECEBFF" stroke-width="2" d="M18 18a6 6 0 0 0 10 4m0 10a4 4 0 0 0 7 4"/>`,
  satellite: `${stars}<g transform="rotate(-29 32 25)"><path stroke="#C4DFFF" stroke-width="4" d="M9 25h46"/>
    <path fill="#4D65BB" stroke="#ABC7FF" stroke-width="1.5" d="M3 17h16v16H3Zm42 0h16v16H45Z"/>
    <path stroke="#B1CAFF" d="M11 17v16m42-16v16M3 25h16m26 0h16"/>
    <rect x="23" y="12" width="18" height="25" rx="4" fill="#FDAB69"/><path fill="#FFE0A4" d="M23 17h18v9H23Z"/>
    <path fill="#E4E6FF" d="M19 39q13-14 26 0-13 7-26 0Z"/><path stroke="#DDE5FF" stroke-width="2" d="M32 38v8"/><circle cx="32" cy="46" r="2.5" fill="#FFA78A"/></g>`,
  comet: `${stars}<path fill="#7B78DB" d="M19 22Q41 15 60 1 48 24 32 41Z"/><path fill="#CBBEFF" d="m19 26 34-17-21 26Z"/>
    <path fill="#FF947F" d="M12 28 46 16 30 42Z"/><circle cx="23" cy="34" r="12" fill="#FFC27B"/><circle cx="21" cy="35" r="7" fill="#FFF2C8"/>
    <path stroke="#81D7E7" stroke-width="2" stroke-linecap="round" d="M19 15 35 6m6 34 6-9"/>`,
  telescope: `${stars}<path stroke="#ACBBFF" stroke-width="3" stroke-linecap="round" d="m31 23-12 22m12-22 12 22M31 26v17"/>
    <g transform="rotate(-24 32 22)"><rect x="5" y="19" width="18" height="7" rx="2" fill="#9E9FF2"/>
    <path fill="#FFBD74" d="M15 17 52 12v20l-37-4Z"/><path fill="#F28D73" d="M15 24h37v8l-37-4Z"/>
    <rect x="46" y="11" width="8" height="22" rx="2" fill="#C2D5FF"/><path stroke="#6D72B8" stroke-width="4" d="M18 16v13m20-15v17"/></g>
    <circle cx="31" cy="28" r="4" fill="#6168B1" stroke="#BECDF6" stroke-width="2"/>`,
  constellation: `${stars}<path d="m5 27 15-7 10 5L42 9l16 11-17 12-11-7-1 17" fill="none" stroke="#ACB9FC" stroke-width="1.8"/>
    <g fill="#FFDC91"><circle cx="5" cy="27" r="3"/><circle cx="20" cy="20" r="3"/><circle cx="58" cy="20" r="3"/><circle cx="41" cy="32" r="3"/><circle cx="29" cy="42" r="3"/></g>
    <path fill="#FFC087" d="M42 0q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9Z"/><circle cx="30" cy="25" r="5" fill="#87DEDD"/>`,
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

const decodedBlocks = new Map<number, string[]>();

function fluentArtwork(id: FluentIllustrationId): string {
  const index = fluentIds.indexOf(id);
  if (index < 0) throw new RangeError(`Unknown illustration: ${id}`);
  const block = Math.floor(index / blockSize);
  let drawings = decodedBlocks.get(block);
  if (!drawings) {
    drawings = decodeIllustrationBlock(readIllustrationBlock(block));
    decodedBlocks.set(block, drawings);
  }
  return `${shadow}${sparkles}<g transform="translate(10 2) scale(1.375)">${drawings[index % blockSize]}</g>`;
}

export function getThemeIllustrationSize(id: ThemeIllustrationId, central = largeArtwork.has(id)) {
  const large = largeArtwork.has(id);
  const height = central ? 100 : 50;
  const scale = height / (large ? 100 : 50);
  const width = (large ? 144 : 64) * scale;
  return { width, height, scale };
}

export function getThemeIllustration(id: ThemeIllustrationId, central = largeArtwork.has(id)) {
  const { width, height, scale } = getThemeIllustrationSize(id, central);
  const drawing = isFluentIllustration(id) ? fluentArtwork(id) : art[id];
  const body = scale === 1 ? drawing : `<g transform="scale(${scale})">${drawing}</g>`;
  return { width, height, body };
}

const sources = new Map<string, string>();

export function themeIllustrationSrc(id: ThemeIllustrationId, central = largeArtwork.has(id)): string {
  const key = `${id}:${central}`;
  const cached = sources.get(key);
  if (cached) return cached;
  const { width, height, body } = getThemeIllustration(id, central);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  const src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  sources.set(key, src);
  return src;
}
