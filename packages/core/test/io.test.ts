import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  exportToMarkdown,
  exportToOpml,
  exportToXMind,
  getTemplate,
  importLoomindBackup,
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  richTextToPlainText,
  serializeToSvg,
} from "../src/index.js";

describe("@loomind/core I/O codecs", () => {
  it("restores native JSON and rejects unsupported versions and broken references", () => {
    const original = getTemplate("reading-notes").create();
    expect(importLoomindBackup(JSON.stringify(original))).toEqual(original);
    expect(() => importLoomindBackup(JSON.stringify({ ...original, version: 2 }))).toThrow();
    expect(() => importLoomindBackup(JSON.stringify({ ...original, activeSheetId: "missing" }))).toThrow(/activeSheetId/);
    expect(() => importLoomindBackup("not a backup")).toThrow();
  });

  it("round-trips .xmind zip archive losslessly for topics, notes, and summaries", () => {
    const original = getTemplate("reading-notes").create();
    const zipBytes = exportToXMind(original);
    expect(zipBytes.byteLength).toBeGreaterThan(100);

    const imported = importFromXMind(zipBytes);
    expect(imported.sheets).toHaveLength(1);
    expect(richTextToPlainText(imported.sheets[0].rootTopic.title)).toBe("《思考，快与慢》");
    expect(imported.sheets[0].rootTopic.children).toHaveLength(3);
    expect(imported.sheets[0].rootTopic.children[1].note?.text).toContain("系统一");
  });

  it("round-trips Markdown with tasks and notes", () => {
    const okr = getTemplate("quarterly-okr").create();
    const md = exportToMarkdown(okr);
    expect(md).toContain("[x] KR1");
    expect(md).toContain("[ ] KR2");

    const parsed = importFromMarkdown(md);
    expect(richTextToPlainText(parsed.sheets[0].rootTopic.title)).toBe("Q3 增长目标");
    expect(parsed.sheets[0].rootTopic.children[0].children[0].task?.status).toBe("done");
    expect(parsed.sheets[0].rootTopic.children[0].children[1].task?.status).toBe("todo");

    const tooDeep = ["# Root", ...Array.from({ length: 70 }, (_, i) => `${"  ".repeat(i)}- Level ${i}`)].join("\n");
    expect(() => importFromMarkdown(tooDeep)).toThrow(/depth/i);
  });

  it("round-trips OPML 2.0", () => {
    const doc = getTemplate("blank-organic").create();
    const opml = exportToOpml(doc);
    expect(opml).toContain('<opml version="2.0">');

    const imported = importFromOpml(opml);
    expect(richTextToPlainText(imported.sheets[0].rootTopic.title)).toBe("中心主题");
    expect(imported.sheets[0].rootTopic.children).toHaveLength(4);
  });

  it("serializes pure vector SVG with zero foreignObject and native text/tspan", () => {
    const doc = getTemplate("blank-organic").create();
    const svg = serializeToSvg(doc);
    expect(svg).toContain("<svg");
    expect(svg).toContain("<text");
    expect(svg).toContain("<tspan");
    expect(svg).not.toContain("foreignObject");
  });

  it("keeps topic shapes, wrapped labels and shared images in a fitted thumbnail", () => {
    const image = { resourceId: "photo", width: 40, height: 20, pos: "top" as const };
    const root = createTopic("root", "Plan <A> & B", { image, shape: "diamond", children: [
      createTopic("detail", "A long title that needs several lines", { customWidth: 80, shape: "hexagon", subtitle: "Details", image: { ...image, pos: "left" } }),
    ] });
    const doc = createDocument([createSheet("sheet", "Preview", root)]);
    const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>');
    doc.assets.photo = { resourceId: "photo", width: 40, height: 20, mimeType: "image/svg+xml",
      dataBase64: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") };
    const svg = serializeToSvg(doc, { thumbnailSize: { width: 320, height: 160 } });
    expect(svg).toContain("Plan &lt;A&gt; &amp; B");
    expect(svg).toContain(">Details</tspan>");
    expect(svg).not.toContain("A long title that needs several lines</tspan>");
    expect(svg.match(/transform="translate\(/g)).toHaveLength(2);
    expect(svg.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(1);
    expect(svg.match(/<use href="#thumbnail-image-0"/g)).toHaveLength(2);
    expect(serializeToSvg(doc)).not.toContain("data:image/");
    expect(serializeToSvg(doc, { embedImages: true })).toContain("data:image/svg+xml;base64,");
  });

  it("renders relationship arrowheads, task checkboxes/progress rings, labels, equations, and rich text marks in pure vector SVG", () => {
    const richTitle = {
      type: "doc" as const,
      content: [{
        type: "paragraph" as const,
        content: [
          { type: "text" as const, text: "Bold", marks: [{ type: "bold" as const }] },
          { type: "text" as const, text: " Italic", marks: [{ type: "italic" as const }] },
        ],
      }],
    };
    const childDone = createTopic("done-1", "Finished", {
      task: { status: "done" },
      labels: ["P0", "Security"],
      equation: { latex: "E = mc^2" },
    });
    const childTodo = createTopic("todo-1", "Pending", { task: { status: "todo" } });
    const root = createTopic("root", "Root", { children: [childDone, childTodo] });
    root.title = richTitle;
    const sheet = createSheet("sheet", "Fidelity", root, {
      relationships: [{ id: "r1", fromId: "done-1", toId: "todo-1", title: "blocks" }],
    });
    const svg = serializeToSvg(createDocument([sheet]));
    expect(svg).not.toContain("foreignObject");
    expect(svg).toContain('<marker id="rel-arrow-0"');
    expect(svg).toContain('marker-end="url(#rel-arrow-0)"');
    expect(svg).toContain(">blocks</text>");
    expect(svg).toContain('font-weight="700">Bold</tspan>');
    expect(svg).toContain('font-style="italic"> Italic</tspan>');
    expect(svg).toContain(">P0</text>");
    expect(svg).toContain(">Security</text>");
    expect(svg).toContain(">E = mc^2</text>");
    expect(svg).toContain('fill="#10B981"');
  });

  it("preserves rich text marks across wrapped lines and wraps overflowing labels onto multiple rows", () => {
    const wrappedRichTopic = createTopic("wrapped", "placeholder", {
      customWidth: 110,
      labels: ["中文标签一", "中文标签二", "中文标签三", "中文标签四", "中文标签五", "中文标签六"],
    });
    wrappedRichTopic.title = {
      type: "doc",
      content: [{
        type: "paragraph",
        content: [
          { type: "text", text: "Highlighted bold heading ", marks: [{ type: "bold" }] },
          { type: "text", text: "followed by italic continuation words", marks: [{ type: "italic" }] },
        ],
      }],
    };
    const svg = serializeToSvg(createDocument([createSheet("s", "Wrap", wrappedRichTopic)]));
    expect(svg).toContain('font-weight="700"');
    expect(svg).toContain('font-style="italic"');
    for (const label of wrappedRichTopic.labels!) {
      expect(svg).toContain(`>${label}</text>`);
    }
  });
});
