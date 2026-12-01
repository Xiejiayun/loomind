import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Globe, TextQuote, X } from "lucide-react";
import { readWebpage, webpageOrigins } from "./api.js";
import type { SourceAttachment } from "./composer-attachments.js";
import { useI18n } from "./i18n.js";
import { passageLocation, sourceAddress, sourcePassagesAsync, webpagePassages, type CitedPassage } from "./source-material.js";
import type { WebpageSource } from "./webpage-contract.js";

function PassagePreviewItem({ passage, location }: { passage: CitedPassage; location: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{location} · {passage.title}</summary>
    {/* Closed passages can be very large; mount their full text only when requested. */}
    {open && <p>{passage.quote}</p>}
  </details>;
}

export function PassagePreview({ passages }: { passages: CitedPassage[] }) {
  const { locale, t } = useI18n();
  const [page, setPage] = useState(0);
  const pageSize = 20;
  const lastPage = Math.max(0, Math.ceil(passages.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * pageSize;
  useEffect(() => { setPage(0); }, [passages]);
  return <div aria-label={t.source.preview}>
    <div className="lm-attachment-quotes" key={currentPage}>
    {passages.slice(start, start + pageSize).map((passage) => <PassagePreviewItem key={`${passage.page ?? 0}:${passage.paragraph ?? passage.firstLine}`}
      passage={passage} location={passageLocation(passage, locale)}/>)}
    </div>
    {lastPage > 0 && <nav className="lm-passage-pages" aria-label={t.source.previewPages}>
      <button type="button" aria-label={t.source.firstPage} disabled={!currentPage} onClick={() => setPage(0)}><ChevronsLeft size={16}/></button>
      <button type="button" aria-label={t.source.previousPage} disabled={!currentPage} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16}/></button>
      <span role="status">{t.source.previewRange(start + 1, Math.min(start + pageSize, passages.length), passages.length)}</span>
      <button type="button" aria-label={t.source.nextPage} disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16}/></button>
      <button type="button" aria-label={t.source.lastPage} disabled={currentPage === lastPage} onClick={() => setPage(lastPage)}><ChevronsRight size={16}/></button>
    </nav>}
  </div>;
}

export type SourceMode = "text" | "web";

export function SourceAttachmentEditor({ mode, onAttach, onCancel }: {
  mode: SourceMode; onAttach: (source: SourceAttachment) => void; onCancel: () => void;
}) {
  const { locale, t } = useI18n();
  const messages = t.source;
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [webpage, setWebpage] = useState<WebpageSource>();
  const [publishers, setPublishers] = useState<string[]>([]);
  const [publisherError, setPublisherError] = useState("");
  const [reading, setReading] = useState(false);
  const [failure, setFailure] = useState("");
  const version = useRef(0);
  const isWeb = mode === "web";
  const [parsed, setParsed] = useState<{ text: string; passages: CitedPassage[]; error: string }>({ text: "", passages: [], error: "" });
  const [parseProgress, setParseProgress] = useState({ text: "", percent: 0 });
  useEffect(() => {
    if (isWeb) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void sourcePassagesAsync(text, {
        signal: controller.signal,
        onProgress: ({ completed, total }) => setParseProgress({ text, percent: total ? Math.floor(completed / total * 100) : 100 }),
      }).then((passages) => {
        if (!controller.signal.aborted) setParsed({ text, passages, error: "" });
      }, (reason) => {
        if (!controller.signal.aborted) setParsed({ text, passages: [], error: reason instanceof Error ? reason.message : messages.empty });
      });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [text, isWeb, messages.empty]);
  const addressError = useMemo(() => {
    try {
      if (!isWeb) sourceAddress(address, locale);
      return "";
    } catch { return messages.invalidUrl; }
  }, [address, locale, isWeb, messages.invalidUrl]);
  const webPassages = useMemo(() => webpagePassages(webpage?.paragraphs ?? []), [webpage]);
  const parsing = !isWeb && parsed.text !== text;
  const preview = isWeb ? { passages: webPassages, error: "" }
    : { passages: parsing ? [] : parsed.passages, error: addressError || (parsing ? "" : parsed.error) };

  useEffect(() => {
    if (!isWeb) return;
    let active = true;
    const cancelPending = () => { version.current++; };
    webpageOrigins().then((items) => { if (active) setPublishers(items); }, () => { if (active) setPublisherError(messages.webErrors.unavailable); });
    return () => { active = false; cancelPending(); };
  }, [isWeb, messages]);

  async function read() {
    const request = ++version.current;
    setWebpage(undefined); setFailure(""); setReading(true);
    try {
      const result = await readWebpage(address.trim());
      if (request === version.current) setWebpage(result);
    } catch (reason) {
      if (request === version.current) {
        const key = reason instanceof Error ? reason.message : "";
        setFailure(Object.hasOwn(messages.webErrors, key) ? messages.webErrors[key as keyof typeof messages.webErrors] : messages.webErrors.unavailable);
      }
    } finally { if (request === version.current) setReading(false); }
  }

  const title = (name.trim() || preview.passages[0]?.title || "").slice(0, 120);
  return <section className="lm-attachment-panel lm-source-draft" aria-label={isWeb ? messages.web : messages.paste} onKeyDown={(event) => {
    if (event.key === "Escape") { event.preventDefault(); onCancel(); }
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault(); if (isWeb && address.trim() && !reading) void read();
    }
  }}>
    <div className="lm-attachment-heading"><strong>{isWeb ? <Globe size={15}/> : <TextQuote size={15}/>} {isWeb ? messages.web : messages.paste}</strong>
      <button type="button" className="lm-attachment-icon" aria-label={t.common.cancel} onClick={onCancel}><X size={15}/></button></div>
    {isWeb ? <>
      <label>{messages.webUrl}<input autoFocus type="text" inputMode="url" placeholder="https://…" value={address} onChange={(event) => {
        version.current++; setAddress(event.target.value); setWebpage(undefined); setFailure(""); setReading(false);
      }}/></label>
      <small>{messages.webHint}</small>{publishers.length > 0 && <small>{messages.publishers} {publishers.map((url) => new URL(url).host).join(", ")}</small>}
      {publisherError && <p role="alert">{publisherError}</p>}
      {!webpage && <button className="lm-secondary-button" type="button" disabled={!address.trim() || reading} onClick={() => void read()}>{reading ? messages.webReading : messages.webRead}</button>}
      {webpage && <p role="status">{webpage.title} · {messages.webReady} {webpage.url}{webpage.truncated && <> · {messages.webTruncated}</>}</p>}
      {webpage && <small>{messages.webPrivacy}</small>}
    </> : <>
      {/* Preserve source line breaks without synchronously laying out every soft-wrapped line on paste. */}
      <label>{messages.text}<textarea autoFocus wrap="off" value={text} placeholder={messages.hint} onChange={(event) => setText(event.target.value)}/></label>
      <div className="lm-attachment-fields"><label>{messages.name}<input value={name} placeholder={preview.passages[0]?.title} maxLength={120} onChange={(event) => setName(event.target.value)}/></label>
        <label>{messages.url}<input inputMode="url" value={address} onChange={(event) => setAddress(event.target.value)}/></label></div>
    </>}
    {(preview.error || failure) && <p className="lm-form-error" role="alert">{preview.error || failure}</p>}
    {parsing && <p role="status">{t.attachments.textProgress(parseProgress.text === text ? parseProgress.percent : 0)}</p>}
    {preview.passages.length > 0 && <PassagePreview passages={preview.passages}/>}
    {(!isWeb || webpage) && <button type="button" className="lm-secondary-button" disabled={parsing || !!preview.error || !preview.passages.length || !title} onClick={() => onAttach({
      kind: "source", origin: mode, title, name: webpage?.title || title, address: webpage?.url ?? address, passages: preview.passages,
      summary: webpage?.truncated ? messages.webTruncated : undefined,
    })}>{t.attachments.attach}</button>}
  </section>;
}
