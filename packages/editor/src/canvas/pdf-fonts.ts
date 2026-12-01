import type { jsPDF } from "jspdf";

const family = "Loomind Noto Sans SC";
const fontUrls = {
  normal: new URL("../fonts/NotoSansSC-Regular.ttf", import.meta.url).href,
  bold: new URL("../fonts/NotoSansSC-Bold.ttf", import.meta.url).href,
};
type FontStyle = keyof typeof fontUrls;
const fonts = new Map<FontStyle, Promise<string>>();

function loadFont(style: FontStyle): Promise<string> {
  const cached = fonts.get(style);
  if (cached) return cached;
  const loading = (async () => {
    const response = await fetch(fontUrls[style]);
    if (!response.ok) throw new Error(`PDF font could not be loaded (${response.status})`);
    const bytes = await response.arrayBuffer();
    // svg2pdf measures text in the browser, so it must use the same face as the PDF.
    const face = await new FontFace(family, bytes, { weight: style === "bold" ? "700" : "400" }).load();
    document.fonts.add(face);
    const data = new Uint8Array(bytes);
    const chunks: string[] = [];
    for (let offset = 0; offset < data.length; offset += 8192) {
      chunks.push(String.fromCharCode(...data.subarray(offset, offset + 8192)));
    }
    return btoa(chunks.join(""));
  })();
  fonts.set(style, loading);
  void loading.catch(() => fonts.delete(style));
  return loading;
}

/** Embed Unicode fonts only for text that cannot use the standard PDF fonts. */
export async function preparePdfFonts(svg: Element, pdf: jsPDF): Promise<void> {
  const texts = Array.from(svg.querySelectorAll("text"))
    // eslint-disable-next-line no-control-regex
    .filter((text) => /[^\u0000-\u00ff]/u.test(text.textContent ?? ""));
  const styles = new Set<FontStyle>();
  for (const text of texts) {
    for (const element of [text, ...text.querySelectorAll("tspan")]) {
      const weight = element.getAttribute("font-weight") ?? text.getAttribute("font-weight") ?? "400";
      const style = weight === "bold" || Number(weight) >= 600 ? "bold" : "normal";
      styles.add(style);
      element.setAttribute("font-family", family);
      // svg2pdf resolves numeric 500/600 to separate styles; use our two embedded faces.
      element.setAttribute("font-weight", style === "bold" ? "700" : "400");
    }
  }
  await Promise.all(Array.from(styles, async (style) => {
    const filename = `NotoSansSC-${style}.ttf`;
    pdf.addFileToVFS(filename, await loadFont(style));
    pdf.addFont(filename, family, style);
  }));
}
