import type { jsPDF } from "jspdf";

const family = "Loomind Noto Sans SC";
const fontUrls = {
  normal: new URL("../fonts/NotoSansSC-Regular.ttf", import.meta.url).href,
  bold: new URL("../fonts/NotoSansSC-Bold.ttf", import.meta.url).href,
};
type FontStyle = keyof typeof fontUrls;

const loadedFaces = new Set<FontStyle>();
const inflightLoads = new Map<FontStyle, Promise<string>>();

/**
 * Fetches a bundled CJK TTF font on demand, registers its browser `FontFace`
 * once for `svg2pdf` text measurement, and returns the base64 payload for jsPDF.
 * Unlike a permanent module-level string cache, the ~14 MB base64 string is
 * released from `inflightLoads` once the export resolves so heap memory is freed
 * while the browser's HTTP cache serves subsequent exports instantly.
 */
function loadFont(style: FontStyle): Promise<string> {
  const inflight = inflightLoads.get(style);
  if (inflight) return inflight;
  const loading = (async () => {
    const response = await fetch(fontUrls[style]);
    if (!response.ok) throw new Error(`PDF font could not be loaded (${response.status})`);
    const bytes = await response.arrayBuffer();
    // svg2pdf measures text in the browser, so it must use the same face as the PDF.
    if (!loadedFaces.has(style)) {
      const face = await new FontFace(family, bytes, { weight: style === "bold" ? "700" : "400" }).load();
      document.fonts.add(face);
      loadedFaces.add(style);
    }
    const data = new Uint8Array(bytes);
    const chunks: string[] = [];
    for (let offset = 0; offset < data.length; offset += 8192) {
      chunks.push(String.fromCharCode(...data.subarray(offset, offset + 8192)));
    }
    return btoa(chunks.join(""));
  })();
  inflightLoads.set(style, loading);
  void loading.finally(() => {
    if (inflightLoads.get(style) === loading) {
      inflightLoads.delete(style);
    }
  });
  return loading;
}

/**
 * Standard PDF 14-fonts (Helvetica / WinAnsiEncoding, PDF 1.7 Table D.1) support
 * U+0000..U+00FF plus these 27 Latin/punctuation code points in U+0100..U+2122
 * (smart quotes ‘ ’ “ ”, en/em dashes – —, ellipsis …, bullet •, €, ™, etc.).
 * Checking WinAnsi directly avoids downloading 21.2 MB of CJK TTF fonts whenever
 * an English or Western European mind map uses typographic quotes, dashes, or bullets.
 */
const WIN_ANSI_EXTRA_CODEPOINTS = new Set<number>([
  0x0152, // Œ
  0x0153, // œ
  0x0160, // Š
  0x0161, // š
  0x0178, // Ÿ
  0x017d, // Ž
  0x017e, // ž
  0x0192, // ƒ
  0x02c6, // ˆ
  0x02dc, // ˜
  0x2013, // – en dash
  0x2014, // — em dash
  0x2018, // ‘ left single quotation mark
  0x2019, // ’ right single quotation mark / apostrophe
  0x201a, // ‚ single low-9 quotation mark
  0x201c, // “ left double quotation mark
  0x201d, // ” right double quotation mark
  0x201e, // „ double low-9 quotation mark
  0x2020, // † dagger
  0x2021, // ‡ double dagger
  0x2022, // • bullet
  0x2026, // … horizontal ellipsis
  0x2030, // ‰ per mille sign
  0x2039, // ‹ single left-pointing angle quotation mark
  0x203a, // › single right-pointing angle quotation mark
  0x20ac, // € euro sign
  0x2122, // ™ trade mark sign
]);

/** Common typographic equivalents normalized into WinAnsi when no CJK/non-WinAnsi script is present. */
const WIN_ANSI_PUNCTUATION_FALLBACKS: Readonly<Record<string, string>> = {
  "\u00a0": " ", // non-breaking space
  "\u2009": " ", // thin space
  "\u200a": " ", // hair space
  "\u200b": "", // zero-width space
  "\u2010": "-", // hyphen
  "\u2011": "-", // non-breaking hyphen
  "\u2012": "\u2013", // figure dash -> en dash
  "\u2015": "\u2014", // horizontal bar -> em dash
  "\u2212": "-", // minus sign -> hyphen-minus
  "\u2192": "->", // →
  "\u2190": "<-", // ←
  "\u2194": "<->", // ↔
  "\u21d2": "=>", // ⇒
  "\u2264": "<=", // ≤
  "\u2265": ">=", // ≥
  "\u2260": "!=", // ≠
  "\u2248": "~=", // ≈
};

export function requiresUnicodePdfFont(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x00ff) continue;
    if (WIN_ANSI_EXTRA_CODEPOINTS.has(cp)) continue;
    if (Object.hasOwn(WIN_ANSI_PUNCTUATION_FALLBACKS, ch)) continue;
    return true;
  }
  return false;
}

function normalizeWinAnsiTextNodes(element: Element): void {
  const walker = element.ownerDocument.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  let node = walker.nextNode();
  while (node) {
    const val = node.nodeValue;
    if (val) {
      let changed = false;
      let out = "";
      for (const ch of val) {
        if (Object.hasOwn(WIN_ANSI_PUNCTUATION_FALLBACKS, ch)) {
          out += WIN_ANSI_PUNCTUATION_FALLBACKS[ch];
          changed = true;
        } else {
          out += ch;
        }
      }
      if (changed) node.nodeValue = out;
    }
    node = walker.nextNode();
  }
}

/** Embed Unicode fonts only for text that cannot use the standard PDF fonts. */
export async function preparePdfFonts(svg: Element, pdf: jsPDF): Promise<void> {
  const allTexts = Array.from(svg.querySelectorAll("text"));
  const unicodeTexts: Element[] = [];
  for (const text of allTexts) {
    if (requiresUnicodePdfFont(text.textContent ?? "")) {
      unicodeTexts.push(text);
    } else {
      normalizeWinAnsiTextNodes(text);
    }
  }
  const styles = new Set<FontStyle>();
  for (const text of unicodeTexts) {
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
