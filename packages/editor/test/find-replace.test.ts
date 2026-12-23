import { describe, expect, it } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  richTextToPlainText,
  validateDocumentInvariants,
  type RichTextDoc,
} from "@loomind/core";
import { LoroSyncAdapter } from "@loomind/core/loro";
import {
  buildReplaceCommandsForTopic,
  findAncestorTopicIds,
  findTopicsInSheet,
  replaceAllInSheet,
  replaceInRichText,
} from "../src/chrome/find-replace.js";

describe("find-and-replace engine", () => {
  it("finds matches across titles, subtitles, notes, labels, floating topics, and summaries", () => {
    const root = createTopic("root", "Alpha Plan", {
      children: [
        createTopic("t1", "Design", {
          subtitle: "alpha phase",
          labels: ["Alpha-Team"],
        }),
        createTopic("t2", "Implementation", {
          note: { format: "markdown", text: "Check ALPHA specs twice: alpha" },
        }),
      ],
    });
    const sheet = createSheet("s1", "Sheet", root, {
      floatingTopics: [createTopic("flt-1", "Alpha note")],
      summaries: [
        {
          id: "sum-1",
          parentId: "root",
          startIndex: 0,
          endIndex: 1,
          brace: "curly",
          topic: createTopic("sumt-1", "Alpha summary"),
        },
      ],
    });

    const insensitive = findTopicsInSheet(sheet, "alpha");
    expect(insensitive.map((m) => m.topicId)).toEqual(["root", "t1", "t2", "flt-1", "sumt-1"]);
    expect(insensitive[1]).toMatchObject({ subtitleMatches: 1, labelMatches: 1, totalMatches: 2 });
    expect(insensitive[2]).toMatchObject({ noteMatches: 2, totalMatches: 2 });

    const sensitive = findTopicsInSheet(sheet, "Alpha", { caseSensitive: true });
    expect(sensitive.map((m) => m.topicId)).toEqual(["root", "t1", "flt-1", "sumt-1"]);
  });

  it("replaces within RichTextDoc while preserving inline marks and cross-mark boundaries", () => {
    const rich: RichTextDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hello " },
            { type: "text", text: "foo", marks: [{ type: "bold" }] },
            { type: "text", text: "bar", marks: [{ type: "italic" }] },
            { type: "text", text: " foo!", marks: [{ type: "highlight", attrs: { backgroundColor: "#FEF08AFF" } }] },
          ],
        },
      ],
    };

    const res = replaceInRichText(rich, "foobar", "QUX");
    expect(res.count).toBe(1);
    expect(richTextToPlainText(res.doc)).toBe("Hello QUX foo!");
    // Replaced span keeps the mark of the starting run ("bold")
    expect(res.doc.content[0].content?.[1]).toEqual({
      type: "text",
      text: "QUX",
      marks: [{ type: "bold" }],
    });
    // Remaining highlight mark stays intact
    expect(res.doc.content[0].content?.[2]?.marks).toEqual([
      { type: "highlight", attrs: { backgroundColor: "#FEF08AFF" } },
    ]);
  });

  it("inherits each match's starting marks across empty runs and adjacent Unicode matches", () => {
    const rich: RichTextDoc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [
          { type: "text", text: "pre" },
          { type: "text", text: "", marks: [{ type: "strike" }] },
          { type: "text", text: "🌿", marks: [{ type: "highlight", attrs: { backgroundColor: "#FEF08AFF" } }] },
          { type: "text", text: "a", marks: [{ type: "code" }] },
          { type: "text", text: "b🌿AB", marks: [{ type: "italic" }] },
          { type: "text", text: "post" },
        ] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "🌿ab🌿ab" }] },
      ],
    };
    const result = replaceInRichText(rich, "🌿ab", "$&");
    expect(result.count).toBe(4);
    const first = result.doc.content[0].content!;
    expect(first).toEqual([
      { type: "text", text: "pre" },
      { type: "text", text: "$&", marks: [{ type: "highlight", attrs: { backgroundColor: "#FEF08AFF" } }] },
      { type: "text", text: "$&", marks: [{ type: "italic" }] },
      { type: "text", text: "post" },
    ]);
    expect(first[1].marks![0].attrs).not.toBe(rich.content[0].content![2].marks![0].attrs);
    expect(result.doc.content[1]).toBe(rich.content[1]);
    expect(result.doc.content[2].content).toEqual([{ type: "text", text: "$&$&" }]);
    expect(replaceInRichText(rich, "missing", "").doc).toBe(rich);
    const removed = replaceInRichText(rich, "🌿ab", "");
    expect(removed.doc.content[0].content).toEqual([{ type: "text", text: "prepost" }]);
    expect(removed.doc.content[2]).toEqual({ type: "paragraph" });
  });

  it("builds undoable replace commands that keep the document schema-valid", () => {
    const root = createTopic("root", "V1 Roadmap", {
      children: [
        createTopic("c1", "V1 Launch", {
          subtitle: "V1 milestone",
          note: { format: "markdown", text: "Ship V1 soon" },
          labels: ["V1"],
        }),
      ],
    });
    const doc = createDocument([createSheet("s1", "Sheet", root)]);
    const adapter = new LocalImmerSyncAdapter(doc);

    const { commands, count } = buildReplaceCommandsForTopic("s1", doc.sheets[0].rootTopic.children[0], "V1", "V2");
    expect(count).toBe(4);
    for (const cmd of commands) {
      adapter.applyCommand(cmd);
    }

    const updated = adapter.getDocument();
    const c1 = updated.sheets[0].rootTopic.children[0];
    expect(richTextToPlainText(c1.title)).toBe("V2 Launch");
    expect(c1.subtitle).toBe("V2 milestone");
    expect(c1.note?.text).toBe("Ship V2 soon");
    expect(c1.labels).toEqual(["V2"]);
    expect(MindmapDocumentSchema.safeParse(updated).success).toBe(true);
    expect(validateDocumentInvariants(updated)).toEqual([]);
  });

  for (const Adapter of [LocalImmerSyncAdapter, LoroSyncAdapter]) {
    it(`publishes the complete sheet replacement once and supports undo and redo (${Adapter.name})`, () => {
      const sheet = createSheet("sheet", "Sheet", createTopic("root", "Alpha", {
        children: [createTopic("branch", "Alpha task", {
          subtitle: "Alpha brief", labels: ["Alpha", "alpha"], note: { format: "markdown", text: "Alpha note" },
        })],
      }), { floatingTopics: [createTopic("floating", "Alpha idea")] });
      const original = createDocument([sheet, createSheet("other", "Other", createTopic("extra", "Alpha"))]);
      const adapter = new Adapter(original);
      const changes: string[][] = [];
      adapter.subscribe((_doc, dirty) => changes.push([...dirty].sort()));
      const options = { caseSensitive: true };
      const matches = findTopicsInSheet(sheet, "Alpha", options);
      replaceAllInSheet(sheet, matches, "Alpha", "Beta", options, adapter.applyCommand.bind(adapter));
      expect(changes).toEqual([["branch", "floating", "root"]]);
      const updated = adapter.getDocument();
      expect(findTopicsInSheet(updated.sheets[0], "Alpha", options)).toEqual([]);
      expect(findTopicsInSheet(updated.sheets[0], "Beta").map(match => match.totalMatches)).toEqual([1, 4, 1]);
      expect(updated.sheets[0].rootTopic.children[0].labels).toEqual(["Beta", "alpha"]);
      expect(updated.sheets[1]).toEqual(original.sheets[1]);
      adapter.undo();
      expect(adapter.getDocument()).toEqual(original);
      expect(adapter.canUndo()).toBe(false);
      adapter.redo();
      expect(adapter.getDocument()).toEqual(updated);
    });

    it(`bounds large replacement batches while retaining a single undo step (${Adapter.name})`, () => {
      const children = Array.from({ length: 1_500 }, (_, index) => createTopic(`topic-${index}`, "Alpha"));
      const sheet = createSheet("sheet", "Sheet", createTopic("root", "Root", { children }));
      const original = createDocument([sheet]);
      const adapter = new Adapter(original);
      let updates = 0;
      adapter.subscribe(() => { updates += 1; });
      replaceAllInSheet(sheet, findTopicsInSheet(sheet, "Alpha"), "Alpha", "Beta", {}, adapter.applyCommand.bind(adapter));
      expect(updates).toBeGreaterThan(1);
      expect(updates).toBeLessThan(10);
      expect(findTopicsInSheet(adapter.getDocument().sheets[0], "Beta")).toHaveLength(children.length);
      adapter.undo();
      expect(adapter.getDocument()).toEqual(original);
      expect(adapter.canUndo()).toBe(false);
    });
  }

  it("stops at the first rejected replacement batch and ignores empty matches", () => {
    const children = Array.from({ length: 1_500 }, (_, index) => createTopic(`topic-${index}`, "Alpha"));
    const sheet = createSheet("sheet", "Sheet", createTopic("root", "Root", { children }));
    let attempts = 0;
    const reject = () => {
      attempts += 1;
      return { code: "INVALID_COMMAND" as const, message: "Rejected" };
    };
    replaceAllInSheet(sheet, [], "Alpha", "Beta", {}, reject);
    expect(attempts).toBe(0);
    replaceAllInSheet(sheet, findTopicsInSheet(sheet, "Alpha"), "Alpha", "Beta", {}, reject);
    expect(attempts).toBe(1);
  });

  it("returns ancestor chain for auto-expanding collapsed branches", () => {
    const root = createTopic("root", "Root", {
      children: [
        createTopic("a", "A", {
          collapsed: true,
          children: [createTopic("b", "B", { children: [createTopic("c", "C")] })],
        }),
      ],
    });
    const sheet = createSheet("s1", "Sheet", root);
    expect(findAncestorTopicIds(sheet, "c")).toEqual(["root", "a", "b"]);
  });
});
