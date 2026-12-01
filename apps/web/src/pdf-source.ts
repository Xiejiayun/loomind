import type { Locale } from "@mindmap/core";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { getWebMessages } from "./i18n.js";
import { sourcePassagesAsync, type CitedPassage } from "./source-material.js";
import { reportSourceProgress, waitForSourceRead, yieldSourceRead, type SourceReadOptions } from "./source-read.js";

GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfSource { filename: string; pages: number; emptyPages: number[]; passages: CitedPassage[] }

export async function readPdfSource(file: File, locale: Locale, options: SourceReadOptions = {}): Promise<PdfSource> {
  const messages = getWebMessages(locale).source;
  reportSourceProgress(options, { phase: "reading", completed: 0, total: file.size });
  const data = new Uint8Array(await waitForSourceRead(file.arrayBuffer(), options.signal));
  options.signal?.throwIfAborted();
  const task = getDocument({ data, useSystemFonts: false, disableFontFace: true,
    cMapUrl: new URL(`${import.meta.env.BASE_URL}pdf-cmaps/`, location.origin).href, cMapPacked: true, useWorkerFetch: true, useWasm: false });
  let destroying: Promise<void> | undefined;
  const destroy = () => destroying ??= task.destroy();
  const abort = () => { void destroy(); };
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    options.signal?.throwIfAborted();
    const pdf = await waitForSourceRead(task.promise, options.signal);
    reportSourceProgress(options, { phase: "pdf", completed: 0, total: pdf.numPages });
    const passages: CitedPassage[] = [];
    const emptyPages: number[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      options.signal?.throwIfAborted();
      const page = await waitForSourceRead(pdf.getPage(pageNumber), options.signal);
      try {
        options.signal?.throwIfAborted();
        const content = await waitForSourceRead(page.getTextContent({ disableNormalization: true }), options.signal);
        const fragments: string[] = [];
        for (const [index, item] of content.items.entries()) {
          if (index > 0 && index % 1024 === 0) await yieldSourceRead(options.signal);
          if (!("str" in item)) continue;
          fragments.push(item.str);
          if (item.hasEOL) fragments.push("\n");
        }
        const extracted = await sourcePassagesAsync(fragments.join(""), { signal: options.signal });
        if (!extracted.length) emptyPages.push(pageNumber);
        for (const passage of extracted) passages.push({ ...passage, page: pageNumber });
      } finally { page.cleanup(); }
      reportSourceProgress(options, { phase: "pdf", completed: pageNumber, total: pdf.numPages });
      await yieldSourceRead(options.signal);
    }
    if (!passages.length) throw new Error(messages.pdfEmpty);
    return { filename: file.name, pages: pdf.numPages, emptyPages, passages };
  } catch (reason) {
    options.signal?.throwIfAborted();
    if (reason instanceof Error && reason.name === "PasswordException") throw new Error(messages.pdfPassword, { cause: reason });
    if (reason instanceof Error && reason.name === "InvalidPDFException") throw new Error(messages.pdfInvalid, { cause: reason });
    throw reason;
  } finally {
    options.signal?.removeEventListener("abort", abort);
    await destroy();
  }
}
