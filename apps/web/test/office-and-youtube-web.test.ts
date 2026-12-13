import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { importMindmapFile, SUPPORTED_IMPORT_EXTENSIONS } from "../src/file-import.js";
import {
  buildSourceTaskSession,
  createNamedSource,
  parseNamedSourceFile,
  sourcePassages,
  updateNamedSourceText,
  updateNamedSourceVideoUrl,
} from "../src/sources/preflight.js";

function makeMinimalDocxFile(name: string, heading: string, paragraph: string): File {
  const zip = zipSync({
    "word/document.xml": strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>${heading}</w:t></w:r></w:p><w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p></w:body></w:document>`,
    ),
  });
  const ab = zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer;
  return new File([ab], name, {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

describe("Web Office & YouTube source preflight + direct file import", () => {
  it("supports .docx, .pptx, and .xlsx in SUPPORTED_IMPORT_EXTENSIONS and imports DOCX directly", async () => {
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".docx");
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".pptx");
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".xlsx");

    const file = makeMinimalDocxFile("roadmap.docx", "Launch Priorities", "Resolve first-map save drop-off first.");
    const doc = await importMindmapFile(file);
    expect(doc.sheets[0].rootTopic.children).toHaveLength(1);
    expect(doc.sheets[0].rootTopic.children[0].note?.text).toContain("Resolve first-map save drop-off");
  });

  it("combines DOCX passages and YouTube-linked SRT transcript passages into a single validated AiSourceTaskSession", async () => {
    const docxFile = makeMinimalDocxFile("report.docx", "Project Report", "Save button visibility caused drop-off.");
    const docxDraft = await parseNamedSourceFile(docxFile, []);

    const srtDraftBase = createNamedSource();
    let drafts = [docxDraft, { ...srtDraftBase, name: "User Interview" }];
    drafts = updateNamedSourceText(
      drafts,
      srtDraftBase.sourceId,
      "1\n00:12:34,000 --> 00:12:40,000\nBlank canvas caused drop-off before saving.\n",
    );
    drafts = updateNamedSourceVideoUrl(drafts, srtDraftBase.sourceId, "https://www.youtube.com/watch?v=VideoAAA111");

    const ytPassages = sourcePassages(drafts[1]);
    expect(ytPassages).toHaveLength(1);
    expect(ytPassages[0]).toMatchObject({
      sourceKind: "web",
      locator: "12:34",
      url: "https://youtu.be/VideoAAA111?t=754",
    });

    const session = await buildSourceTaskSession(
      drafts,
      "What should we solve first next week?",
      "11111111-1111-4111-8111-111111111111",
      "sources_only",
    );
    expect(session.task.mode).toBe("sources_only");
    expect(session.task.sources).toHaveLength(2);
    expect(session.sourcePassages.some((p) => p.sourceName === "report.docx" && p.sourceKind === "text")).toBe(true);
    expect(
      session.sourcePassages.some(
        (p) => p.sourceName === "User Interview" && p.sourceKind === "web" && p.url === "https://youtu.be/VideoAAA111?t=754",
      ),
    ).toBe(true);
  });
});
