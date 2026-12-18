import type { MindmapThemeConfig } from "../model/document.js";

function paperTile(width: number, height: number, body: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`;
  return { width, height, body, src: `data:image/svg+xml,${encodeURIComponent(svg)}` };
}

const stardust = paperTile(287, 229, `
  <g fill="#C3D6FF" opacity=".31">
    <circle cx="21" cy="63" r="1.1"/><circle cx="124" cy="17" r=".8"/><circle cx="175" cy="82" r="1.4"/>
    <circle cx="54" cy="184" r="1.3"/><circle cx="218" cy="153" r=".9"/><circle cx="183" cy="96" r=".6"/>
    <circle cx="94" cy="122" r=".7"/><circle cx="267" cy="34" r="1.1"/><circle cx="107" cy="210" r=".8"/>
    <path d="M234 197q0 3 3 3-3 0-3 3 0-3-3-3 3 0 3-3Z"/>
  </g><circle cx="64" cy="42" r="1.3" fill="#FAD5A0" opacity=".45"/>`);

const contours = paperTile(416, 288, `<g fill="none" stroke="#286956" stroke-width=".85" opacity=".075">
  ${[0, 8, 16, 24, 32].map(offset => `<path transform="translate(0 ${offset})" d="M-1 89C61 89 52 31 144 31S243 134 323 134 357 89 417 89M-1 212C66 212 86 177 154 177S247 246 326 246 355 212 417 212"/>`).join("")}
</g>`);

export function getThemePaper(theme: MindmapThemeConfig) {
  if (theme.canvasColor || theme.skeletonId !== "illustrated-journal" || theme.showIllustrations === false) return;
  if (theme.paletteId === "deep-space") return stardust;
  if (theme.paletteId === "alpine-mist") return contours;
}
