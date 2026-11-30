import {
  serializeToSvg,
  type MindmapDocument,
  type MindmapLayoutResult,
} from "@loomind/core";

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  try {
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function exportToSvgFile(
  doc: MindmapDocument,
  layout: MindmapLayoutResult,
  filename = "mindmap.svg",
  transparentBg = false,
): void {
  const svg = serializeToSvg(doc, { layout, transparentBg });
  downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), filename);
}

export async function exportToPngFile(
  doc: MindmapDocument,
  layout: MindmapLayoutResult,
  opts?: { scale?: 2 | 3; transparentBg?: boolean; filename?: string },
): Promise<void> {
  const scale = opts?.scale ?? 2;
  const svgStr = serializeToSvg(doc, { layout, transparentBg: opts?.transparentBg });
  const parser = new DOMParser();
  const svgEl = parser.parseFromString(svgStr, "image/svg+xml").documentElement;
  const width = Number(svgEl.getAttribute("width") ?? 1200);
  const height = Number(svgEl.getAttribute("height") ?? 800);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("Cannot export a PNG with invalid dimensions");
  }

  const img = new Image();
  const canvas = document.createElement("canvas");
  const svgBlob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Could not load the SVG for PNG export"));
      img.src = url;
    });

    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not create a canvas for PNG export");
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Could not encode the PNG image");
    downloadBlob(blob, opts?.filename ?? `mindmap-${scale}x.png`);
  } finally {
    img.onload = null;
    img.onerror = null;
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * True vector searchable PDF export using jsPDF + svg2pdf.js on pure SVG (zero foreignObject).
 */
export async function exportToVectorPdf(
  doc: MindmapDocument,
  layout: MindmapLayoutResult,
  filename = "mindmap.pdf",
): Promise<void> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([
    import("jspdf"),
    import("svg2pdf.js"),
  ]);
  const svgStr = serializeToSvg(doc, { layout, transparentBg: false });
  const parser = new DOMParser();
  const svgEl = parser.parseFromString(svgStr, "image/svg+xml").documentElement;
  const width = Number(svgEl.getAttribute("width") ?? 1200);
  const height = Number(svgEl.getAttribute("height") ?? 800);

  const pdf = new jsPDF({
    orientation: width >= height ? "landscape" : "portrait",
    unit: "pt",
    format: [width, height],
  });

  await svg2pdf(svgEl, pdf, { x: 0, y: 0, width, height });
  pdf.save(filename);
}
