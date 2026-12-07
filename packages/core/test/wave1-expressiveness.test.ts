import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyMindmapCommand,
  buildSummaryBracePath,
  compileMindmapToBrief,
  computeSheetLayout,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  diffMindmapDocuments,
  exportToOpml,
  exportToXMind,
  importFromOpml,
  importFromXMind,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  safeParseMindmapDocument,
  serializeToSvg,
  validateDocumentInvariants,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapSummary,
  type MindmapTask,
  type SheetIntentProfile,
  type TopicProperty,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("Wave 1 core: intent profile, rich node semantics, atomic transactions, layouts & codecs", () => {
  it("validates, persists, and round-trips SheetIntentProfile across Zod, fast-validate, reducer, Loro, XMind, and Brief compiler", () => {
    const doc = createDocument([
      createSheet("s1", "Cloud Migration", createTopic("root", "Cloud Migration", {
        children: [createTopic("b1", "Compute"), createTopic("b2", "Database")],
      })),
    ]);
    const intent: SheetIntentProfile = {
      goal: "Evaluate AWS vs Cloudflare Workers for Q3 migration",
      scenario: "decision_compare",
      audience: "VP Engineering & Platform Team",
      tone: "analytical",
      granularity: "deep_actionable",
      constraints: ["Budget <= $50k/yr", "Zero downtime cutover"],
      criteria: ["Latency", "Cold start", "Vendor lock-in"],
      sourceSummary: "Synthesized from 3 architecture RFCs",
      updatedAt: "2026-12-07T00:00:00Z",
    };

    const { nextDoc, rejected } = applyMindmapCommand(doc, {
      type: "sheet/setIntent",
      sheetId: "s1",
      intent,
    });
    expect(rejected).toBeUndefined();
    expect(nextDoc.sheets[0].intent).toEqual(intent);
    expect(MindmapDocumentSchema.safeParse(nextDoc).success).toBe(true);
    const fast = safeParseMindmapDocument(nextDoc);
    expect(fast.success).toBe(true);
    expect(validateDocumentInvariants(nextDoc)).toEqual([]);

    // Fast-validate strips unknown keys on intent identically to Zod
    const withExtra = structuredClone(nextDoc) as unknown as Record<string, unknown>;
    ((withExtra.sheets as Record<string, unknown>[])[0].intent as Record<string, unknown>).extra = 123;
    const zodExtra = MindmapDocumentSchema.safeParse(withExtra);
    const fastExtra = safeParseMindmapDocument(withExtra);
    expect(zodExtra.success).toBe(true);
    expect(fastExtra.success).toBe(true);
    if (zodExtra.success && fastExtra.success) {
      expect(fastExtra.data).toEqual(zodExtra.data);
    }

    // Loro snapshot round-trip
    const loro = new LoroSyncAdapter(nextDoc);
    const restoredLoro = LoroSyncAdapter.fromSnapshot(loro.exportSnapshot()).getDocument();
    expect(restoredLoro.sheets[0].intent).toEqual(intent);

    // XMind round-trip
    const restoredXMind = importFromXMind(exportToXMind(nextDoc));
    expect(restoredXMind.sheets[0].intent).toEqual(intent);

    // Brief compiler includes Intent section
    const memo = compileMindmapToBrief(nextDoc, "decision-memo", "en");
    expect(memo).toContain("## Intent & Framing");
    expect(memo).toContain(intent.goal);
    expect(memo).toContain("Budget <= $50k/yr");
    expect(memo).toContain("Vendor lock-in");

    // Clearing intent removes the field cleanly
    const cleared = applyMindmapCommand(nextDoc, {
      type: "sheet/setIntent",
      sheetId: "s1",
      intent: null,
    });
    expect(cleared.nextDoc.sheets[0].intent).toBeUndefined();
  });

  it("supports extended MindmapTask, TopicProperty[] (max 8), edgeLabel, and Relationship semanticKind/arrow across schema, reducer, and Loro", () => {
    const doc = createDocument([
      createSheet("s1", "Decision Flow", createTopic("root", "Gateway Incident SOP", {
        children: [
          createTopic("t1", "Latency > 5s?"),
          createTopic("t2", "Failover to Backup"),
        ],
      })),
    ]);

    const richTask: MindmapTask = {
      status: "in_progress",
      priority: 1,
      owner: "Alice",
      startDate: "2026-12-01",
      dueDate: "2026-12-15",
      progress: 65,
    };
    const props: TopicProperty[] = Array.from({ length: 10 }, (_, idx) => ({
      key: `Dim${idx + 1}`,
      value: `${(idx + 1) * 10}`,
      kind: idx % 2 === 0 ? "score" : "text",
    }));

    const adapter = new LoroSyncAdapter(doc);
    adapter.applyCommand({ type: "topic/setTask", sheetId: "s1", topicId: "t1", task: richTask });
    adapter.applyCommand({ type: "topic/setProperties", sheetId: "s1", topicId: "t1", properties: props });
    adapter.applyCommand({ type: "topic/setEdgeLabel", sheetId: "s1", topicId: "t1", edgeLabel: "If p99 > 5s" });
    adapter.applyCommand({
      type: "relationship/upsert",
      sheetId: "s1",
      relationship: {
        id: "rel-1",
        fromId: "t1",
        toId: "t2",
        title: "triggers",
        semanticKind: "blocks",
        arrow: "both",
      },
    });

    const cur = adapter.getDocument();
    expect(MindmapDocumentSchema.safeParse(cur).success).toBe(true);
    expect(safeParseMindmapDocument(cur).success).toBe(true);
    expect(validateDocumentInvariants(cur)).toEqual([]);

    const t1 = cur.sheets[0].rootTopic.children[0];
    expect(t1.task).toEqual(richTask);
    expect(t1.properties).toHaveLength(8); // capped at 8
    expect(t1.edgeLabel).toBe("If p99 > 5s");
    expect(cur.sheets[0].relationships[0].semanticKind).toBe("blocks");
    expect(cur.sheets[0].relationships[0].arrow).toBe("both");

    // Toggle task preserves rich task metadata while toggling status
    adapter.applyCommand({ type: "topic/toggleTask", sheetId: "s1", topicId: "t1" });
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].task).toEqual({
      ...richTask,
      status: "done",
    });

    // Reject >8 properties in both Zod and fast-validate
    const invalidPropsDoc = structuredClone(cur);
    invalidPropsDoc.sheets[0].rootTopic.children[0].properties = props;
    expect(MindmapDocumentSchema.safeParse(invalidPropsDoc).success).toBe(false);
    expect(safeParseMindmapDocument(invalidPropsDoc).success).toBe(false);

    // Reject invalid progress out of [0, 100]
    const invalidProgressDoc = structuredClone(cur);
    invalidProgressDoc.sheets[0].rootTopic.children[0].task = { status: "blocked", progress: 150 };
    expect(MindmapDocumentSchema.safeParse(invalidProgressDoc).success).toBe(false);
    expect(safeParseMindmapDocument(invalidProgressDoc).success).toBe(false);

    // Loro snapshot round-trip preserves all rich fields
    const restored = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument();
    expect(restored.sheets[0].rootTopic.children[0].task).toEqual({ ...richTask, status: "done" });
    expect(restored.sheets[0].rootTopic.children[0].properties).toHaveLength(8);
    expect(restored.sheets[0].rootTopic.children[0].edgeLabel).toBe("If p99 > 5s");
    expect(restored.sheets[0].relationships[0]).toMatchObject({
      semanticKind: "blocks",
      arrow: "both",
    });
  });

  it("executes atomic batch commands with full rollback on rejection and single-step Undo across Local and Loro adapters", () => {
    const base = createDocument([
      createSheet("s1", "Batch Test", createTopic("root", "Root", {
        children: [createTopic("b1", "One"), createTopic("b2", "Two")],
      })),
    ]);

    // 1. Atomic rollback when a later command is rejected (invalid href)
    const rejectedRes = applyMindmapCommand(base, {
      type: "batch",
      label: "Should rollback",
      commands: [
        { type: "topic/addChild", sheetId: "s1", parentId: "b1", newId: "c1", title: createRichText("Added") },
        { type: "topic/setHref", sheetId: "s1", topicId: "c1", href: { kind: "url", target: "javascript:alert(1)" } },
      ],
    });
    expect(rejectedRes.rejected?.code).toBe("INVALID_HREF");
    expect(rejectedRes.nextDoc).toBe(base);
    expect(rejectedRes.patches).toEqual([]);

    // 2. Successful multi-command batch reverts in strictly 1 Undo step on both adapters
    const batchCmd = {
      type: "batch" as const,
      sheetId: "s1",
      label: "AI stream batch",
      commands: [
        { type: "topic/addChild" as const, sheetId: "s1", parentId: "b1", newId: "c1", title: createRichText("Child 1") },
        { type: "topic/setTask" as const, sheetId: "s1", topicId: "c1", task: { status: "blocked" as const, priority: 1 as const } },
        { type: "topic/setEdgeLabel" as const, sheetId: "s1", topicId: "c1", edgeLabel: "Critical" },
        { type: "relationship/upsert" as const, sheetId: "s1", relationship: { id: "r1", fromId: "c1", toId: "b2", semanticKind: "depends" as const } },
      ],
    };

    for (const adapter of [new LocalImmerSyncAdapter(base), new LoroSyncAdapter(base)]) {
      expect(adapter.applyCommand(batchCmd)).toBeUndefined();
      expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toHaveLength(1);
      expect(adapter.getDocument().sheets[0].relationships).toHaveLength(1);
      expect(adapter.canUndo()).toBe(true);

      adapter.undo();
      expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toHaveLength(0);
      expect(adapter.getDocument().sheets[0].relationships).toHaveLength(0);
      expect(adapter.canUndo()).toBe(false);

      adapter.redo();
      expect(adapter.getDocument().sheets[0].rootTopic.children[0].children[0].task?.status).toBe("blocked");
      expect(adapter.getDocument().sheets[0].relationships).toHaveLength(1);
    }
  });

  it("merges streaming edits across >600ms into strictly 1 Undo step via beginTransaction/endTransaction on both Local and Loro adapters", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T00:00:00.000Z"));

    const base = createDocument([
      createSheet("s1", "Stream", createTopic("root", "Root", { children: [] })),
    ]);

    for (const adapter of [new LocalImmerSyncAdapter(base), new LoroSyncAdapter(base)]) {
      // Pre-transaction edit should remain a separate Undo step
      adapter.applyCommand({
        type: "topic/setTitle",
        sheetId: "s1",
        topicId: "root",
        title: createRichText("Before Stream"),
      });
      vi.advanceTimersByTime(1500);

      // Streaming transaction spanning 5 seconds (> 600ms coalesce window)
      adapter.beginTransaction("ai-generate-1");
      adapter.applyCommand({
        type: "topic/addChild",
        sheetId: "s1",
        parentId: "root",
        newId: "n1",
        title: createRichText("Branch 1"),
      });
      vi.advanceTimersByTime(2000);
      adapter.applyCommand({
        type: "topic/addChild",
        sheetId: "s1",
        parentId: "root",
        newId: "n2",
        title: createRichText("Branch 2"),
      });
      vi.advanceTimersByTime(2500);
      adapter.applyCommand({
        type: "topic/setNote",
        sheetId: "s1",
        topicId: "n2",
        text: "Detailed note from stream tail",
      });
      adapter.endTransaction();

      expect(adapter.getDocument().sheets[0].rootTopic.children).toHaveLength(2);

      // 1st Undo reverts the ENTIRE 4.5-second streaming transaction at once
      adapter.undo();
      expect(adapter.getDocument().sheets[0].rootTopic.children).toHaveLength(0);
      expect(adapter.getDocument().sheets[0].rootTopic.title).toEqual(createRichText("Before Stream"));
      expect(adapter.canUndo()).toBe(true);

      // 2nd Undo reverts the pre-transaction edit
      adapter.undo();
      expect(adapter.getDocument().sheets[0].rootTopic.title).toEqual(createRichText("Root"));
      expect(adapter.canUndo()).toBe(false);
    }
  });

  it("fixes Loro V2 sheet fallback enums to valid bilateral/balanced values", () => {
    const doc = createDocument([
      createSheet("s1", "Fallback Check", createTopic("root", "Root")),
    ]);
    const adapter = new LoroSyncAdapter(doc);
    // Simulate a V2 Loro doc missing direction/spacing keys in sheetMeta
    const sheetMeta = adapter.getLoroDoc().getMap("sheetMeta");
    sheetMeta.delete("s1:direction");
    sheetMeta.delete("s1:spacing");
    adapter.getLoroDoc().commit();

    const restored = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument();
    expect(restored.sheets[0].direction).toBe("bilateral");
    expect(restored.sheets[0].spacing).toBe("balanced");
    expect(MindmapDocumentSchema.safeParse(restored).success).toBe(true);
  });

  it("upgrades matrix (>2 columns), treeTable (property headers & aligned cells), timeline (vertical direction), relationship edge ports, 4 summary braces, and edgeLabel", () => {
    // 1. Matrix dynamic multi-column layout (6 children -> 3 columns, 8 children -> 4 columns, zero horizontal card overlap)
    const matrix6 = createDocument([
      createSheet("m6", "Matrix 6", createTopic("root", "Options", {
        children: Array.from({ length: 6 }, (_, i) =>
          createTopic(`opt-${i}`, `Option ${i + 1}`, {
            children: [createTopic(`opt-${i}-d`, `Detail ${i + 1}`)],
          }),
        ),
      }), { structure: "matrix" }),
    ]);
    const layout6 = computeSheetLayout(matrix6);
    const firstRowYs = new Set([0, 1, 2].map((i) => layout6.nodes.get(`opt-${i}`)!.box.y));
    expect(firstRowYs.size).toBe(1); // 3 cards on row 0
    expect(layout6.nodes.get("opt-3")!.box.y).toBeGreaterThan(layout6.nodes.get("opt-0")!.box.y);

    const matrix8 = createDocument([
      createSheet("m8", "Matrix 8", createTopic("root", "8 Pillars", {
        children: Array.from({ length: 8 }, (_, i) => createTopic(`p-${i}`, `Pillar ${i + 1}`)),
      }), { structure: "matrix" }),
    ]);
    const layout8 = computeSheetLayout(matrix8);
    const firstRow8Ys = new Set([0, 1, 2, 3].map((i) => layout8.nodes.get(`p-${i}`)!.box.y));
    expect(firstRow8Ys.size).toBe(1); // 4 cards on row 0

    // 2. Tree-table with structured properties emits column headers & aligned cells; without properties remains clean
    const ttNoProps = createDocument([
      createSheet("tt0", "Plain Table", createTopic("root", "Plain", {
        children: [createTopic("a", "A"), createTopic("b", "B")],
      }), { structure: "treeTable" }),
    ]);
    const ttNoPropsLayout = computeSheetLayout(ttNoProps);
    expect(ttNoPropsLayout.tableHeaders).toBeUndefined();
    expect(ttNoPropsLayout.tableCells).toBeUndefined();

    const ttWithProps = createDocument([
      createSheet("tt1", "Vendor Matrix", createTopic("root", "Vendors", {
        children: [
          createTopic("v1", "Cloudflare", {
            properties: [
              { key: "Cost", value: "$20/mo", kind: "text" },
              { key: "Score", value: "9.5", kind: "score" },
            ],
          }),
          createTopic("v2", "AWS", {
            properties: [
              { key: "Cost", value: "$120/mo", kind: "text" },
              { key: "Score", value: "8.2", kind: "score" },
            ],
          }),
        ],
      }), { structure: "treeTable" }),
    ]);
    const ttPropsLayout = computeSheetLayout(ttWithProps);
    expect(ttPropsLayout.tableHeaders?.map((h) => h.propertyKey).filter(Boolean)).toEqual(["Cost", "Score"]);
    expect(ttPropsLayout.tableCells).toHaveLength(4);
    const costHeader = ttPropsLayout.tableHeaders!.find((h) => h.propertyKey === "Cost")!;
    const v1CostCell = ttPropsLayout.tableCells!.find((c) => c.topicId === "v1" && c.propertyKey === "Cost")!;
    expect(v1CostCell.box.x).toBeCloseTo(costHeader.box.x);
    expect(v1CostCell.value).toBe("$20/mo");

    // 3. Timeline vertical direction (topDown & bottomUp) vs horizontal default
    const tlChildren = [createTopic("m1", "Q1"), createTopic("m2", "Q2"), createTopic("m3", "Q3")];
    const tlHoriz = computeSheetLayout(
      createDocument([createSheet("tlh", "H", createTopic("root", "Roadmap", { children: tlChildren }), { structure: "timeline", direction: "leftRight" })]),
    );
    expect(tlHoriz.nodes.get("m2")!.box.x).toBeGreaterThan(tlHoriz.nodes.get("m1")!.box.x);

    const tlDown = computeSheetLayout(
      createDocument([createSheet("tld", "V", createTopic("root", "Roadmap", { children: tlChildren }), { structure: "timeline", direction: "topDown" })]),
    );
    expect(tlDown.nodes.get("m2")!.box.y).toBeGreaterThan(tlDown.nodes.get("m1")!.box.y);
    expect(tlDown.nodes.get("m3")!.box.y).toBeGreaterThan(tlDown.nodes.get("m2")!.box.y);
    expect(tlDown.nodes.get("m1")!.side).toBe("right");
    expect(tlDown.nodes.get("m2")!.side).toBe("left");

    const tlUp = computeSheetLayout(
      createDocument([createSheet("tlu", "VU", createTopic("root", "Roadmap", { children: tlChildren }), { structure: "timeline", direction: "bottomUp" })]),
    );
    expect(tlUp.nodes.get("m2")!.box.y).toBeLessThan(tlUp.nodes.get("m1")!.box.y);

    // 4. All 4 summary brace styles produce distinct valid SVG paths
    const braces: MindmapSummary["brace"][] = ["curly", "bracket", "angled", "round"];
    const bracePaths = new Set(braces.map((b) => buildSummaryBracePath(100, 10, 110, 1, b, 14)));
    expect(bracePaths.size).toBe(4);

    // 5. Relationship perimeter ports + semanticKind/arrow + edgeLabel on LayoutEdge
    const relSheet: MindmapSheet = createSheet("rs", "Logic", createTopic("root", "Decision", {
      children: [
        createTopic("yes", "Approve", { edgeLabel: "Yes" }),
        createTopic("no", "Reject", { edgeLabel: "No" }),
      ],
    }), {
      structure: "logic",
      summaries: [
        { id: "sum1", parentId: "root", startIndex: 0, endIndex: 1, brace: "bracket", topic: createTopic("st1", "Outcome") },
      ],
      relationships: [
        { id: "r1", fromId: "yes", toId: "no", title: "contradicts", semanticKind: "contradicts", arrow: "both" },
      ],
    });
    const relLayout = computeSheetLayout(createDocument([relSheet]));
    const yesEdge = relLayout.edges.find((e) => e.toId === "yes");
    expect(yesEdge?.label).toBe("Yes");
    expect(yesEdge?.labelPos).toBeDefined();

    const lr = relLayout.relationships[0];
    expect(lr.semanticKind).toBe("contradicts");
    expect(lr.arrow).toBe("both");
    expect(lr.startPort).toBeDefined();
    expect(lr.endPort).toBeDefined();
    // Perimeter ports sit outside the centers on the box perimeter
    expect(lr.startPort).not.toEqual(lr.p0);
    expect(lr.endPort).not.toEqual(lr.p3);
    expect(lr.svgPath.startsWith(`M ${Math.round(lr.startPort!.x * 10) / 10} ${Math.round(lr.startPort!.y * 10) / 10}`)).toBe(true);
    // Summary brace uses bracket style (contains H and V, not cubic C)
    expect(relLayout.summaries[0].bracePath).toContain("V");
    expect(relLayout.summaries[0].bracePath).not.toContain("C");
  });

  it("round-trips OPML tasks, XMind full loomind:v1 fidelity, SVG rich rendering, structural diff, and rich Brief compilation", () => {
    // 1. OPML task round-trip
    const opmlDoc = createDocument([
      createSheet("op", "Tasks", createTopic("root", "Sprint", {
        children: [
          createTopic("t1", "Build API", {
            task: { status: "in_progress", priority: 1, owner: "Bob", dueDate: "2026-12-20", progress: 40 },
          }),
          createTopic("t2", "Ship UI", { task: { status: "done" } }),
          createTopic("t3", "Security Review", { task: { status: "blocked" } }),
        ],
      })),
    ]);
    const opmlXml = exportToOpml(opmlDoc);
    expect(opmlXml).toContain('_task="in_progress"');
    expect(opmlXml).toContain('_owner="Bob"');
    const opmlRestored = importFromOpml(opmlXml);
    expect(opmlRestored.sheets[0].rootTopic.children[0].task).toEqual({
      status: "in_progress",
      priority: 1,
      owner: "Bob",
      dueDate: "2026-12-20",
      progress: 40,
    });
    expect(opmlRestored.sheets[0].rootTopic.children[1].task?.status).toBe("done");
    expect(opmlRestored.sheets[0].rootTopic.children[2].task?.status).toBe("blocked");

    // 2. XMind full loomind:v1 round-trip
    const richDoc: MindmapDocument = createDocument([
      createSheet("xm", "Rich Map", createTopic("root", "Architecture", {
        children: [
          createTopic("b1", "Backend", {
            structure: "org",
            edgeLabel: "Core",
            markers: ["priority:1", "flag:red"],
            note: { format: "markdown", text: "Line 1 details\nLine 2 architecture notes" },
            href: { kind: "url", target: "https://loomind.example/arch", label: "RFC" },
            callout: {
              id: "co1",
              title: createRichText("Hot Path"),
              style: { fillColor: "#1E293BFF", strokeColor: "#38BDF8FF", textColor: "#F8FAFCFF" },
            },
            properties: [{ key: "SLA", value: "99.99%", kind: "text" }],
            provenance: {
              origin: "source",
              citations: [{ id: "cit1", sourceName: "RFC-42", sourceKind: "web", locator: "sec 3", url: "https://loomind.example/rfc42" }],
            },
            task: { status: "in_progress", priority: 2, owner: "Lin", progress: 50 },
            children: [createTopic("b1a", "Worker")],
          }),
          createTopic("b2", "Frontend", {
            properties: [{ key: "SLA", value: "99.9%", kind: "text" }],
            task: { status: "blocked" },
          }),
        ],
      }), {
        intent: { goal: "Design resilient v2 platform", scenario: "system_breakdown", criteria: ["Latency", "Cost"] },
        boundaries: [
          {
            id: "bnd-sub",
            target: { kind: "subtree", topicId: "b1" },
            shape: "cloud",
            title: "Platform Core",
            style: { fillColor: "#EFF6FFFF", strokeColor: "#2563EBFF", badgeColor: "#1D4ED8FF" },
          },
          {
            id: "bnd-rng",
            target: { kind: "range", parentId: "root", startIndex: 0, endIndex: 1 },
            shape: "bracket",
            title: "All Services",
            style: { strokeColor: "#059669FF" },
          },
        ],
        summaries: [
          { id: "sum-1", parentId: "root", startIndex: 0, endIndex: 1, brace: "angled", topic: createTopic("sum-t", "End-to-End Platform") },
        ],
        relationships: [
          {
            id: "rel-1",
            fromId: "b2",
            toId: "b1",
            title: "calls API",
            semanticKind: "depends",
            arrow: "both",
            style: { strokeColor: "#7C3AEDFF", strokeWidth: 2.5, dash: "dotted" },
          },
          {
            id: "rel-2",
            fromId: "b1",
            toId: "b2",
            arrow: "none",
          },
        ],
      }),
    ]);

    const xmindImported = importFromXMind(exportToXMind(richDoc));
    const xmSheet = xmindImported.sheets[0];
    const xmB1 = xmSheet.rootTopic.children[0];
    expect(xmSheet.intent).toEqual(richDoc.sheets[0].intent);
    expect(xmB1.structure).toBe("org");
    expect(xmB1.edgeLabel).toBe("Core");
    expect(xmB1.href).toEqual({ kind: "url", target: "https://loomind.example/arch", label: "RFC" });
    expect(xmB1.provenance?.citations?.[0].sourceName).toBe("RFC-42");
    expect(xmB1.callout?.style).toEqual({ fillColor: "#1E293BFF", strokeColor: "#38BDF8FF", textColor: "#F8FAFCFF" });
    expect(xmB1.properties).toEqual([{ key: "SLA", value: "99.99%", kind: "text" }]);
    expect(xmB1.task).toEqual({ status: "in_progress", priority: 2, owner: "Lin", progress: 50 });
    expect(xmSheet.boundaries.find((b) => b.id === "bnd-sub")?.style?.strokeColor).toBe("#2563EBFF");
    expect(xmSheet.boundaries.find((b) => b.id === "bnd-rng")?.shape).toBe("bracket");
    expect(xmSheet.boundaries.find((b) => b.id === "bnd-rng")?.style?.strokeColor).toBe("#059669FF");
    expect(xmSheet.relationships.find((r) => r.id === "rel-1")).toMatchObject({
      semanticKind: "depends",
      arrow: "both",
      style: { strokeColor: "#7C3AEDFF", strokeWidth: 2.5, dash: "dotted" },
    });

    // 3. SVG serializer renders badges, callout custom style, relationship arrows, edgeLabel, and task statuses
    const svg = serializeToSvg(richDoc);
    expect(svg).toContain('data-badge="marker"');
    expect(svg).toContain('data-badge="note"');
    expect(svg).toContain('data-badge="href"');
    expect(svg).toContain('data-badge="provenance"');
    expect(svg).toContain('fill="rgb(30, 41, 59)"'); // custom callout fillColor (#1E293BFF) instead of hardcoded #FEF3C7
    expect(svg).toContain('stroke="rgb(56, 189, 248)"'); // custom callout strokeColor (#38BDF8FF)
    expect(svg).toContain('fill="rgb(248, 250, 252)"'); // custom callout textColor (#F8FAFCFF)
    expect(svg).toContain('marker-start="url(#rel-arrow-'); // arrow: "both"
    expect(svg).toContain(">Core</text>"); // edgeLabel rendered
    expect(svg).toContain('fill="#FEE2E2"'); // blocked task icon

    // 4. Brief compiler includes intent, full multi-line notes, properties table, summaries, and relationships
    const brief = compileMindmapToBrief(richDoc, "prd", "en");
    expect(brief).toContain("## Intent & Framing");
    expect(brief).toContain("Line 2 architecture notes");
    expect(brief).toContain("## Structured Attributes Matrix");
    expect(brief).toContain("| Backend | 99.99% |");
    expect(brief).toContain("## Branch Summaries");
    expect(brief).toContain("End-to-End Platform");
    expect(brief).toContain("## Cross-Branch Relationships");
    expect(brief).toContain("depends — calls API");
    expect(brief).toContain("in_progress · P2 · @Lin · 50%");

    // 5. Structural diff detects moves/reorders, properties/markers/callout/edgeLabel, and sheet-level changes
    const v2 = structuredClone(richDoc);
    // Swap b1 and b2 order + change properties/callout/edgeLabel + add relationship + modify intent
    v2.sheets[0].rootTopic.children.reverse();
    v2.sheets[0].rootTopic.children[1].properties = [{ key: "SLA", value: "99.999%", kind: "text" }];
    v2.sheets[0].rootTopic.children[1].edgeLabel = "Tier-0";
    v2.sheets[0].rootTopic.children[1].markers = ["priority:2"];
    v2.sheets[0].rootTopic.children[1].callout = undefined;
    v2.sheets[0].intent = { goal: "Updated goal" };
    v2.sheets[0].boundaries.pop();

    const diff = diffMindmapDocuments(richDoc, v2);
    expect(diff.moved?.map((m) => m.topicId)).toEqual(expect.arrayContaining(["b1", "b2"]));
    const b1Diff = diff.modified.find((m) => m.topicId === "b1");
    expect(b1Diff?.changedFields).toEqual(
      expect.arrayContaining(["properties", "edgeLabel", "markers", "callout", "moved"]),
    );
    expect(diff.sheetChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "intent", change: "modified" }),
        expect.objectContaining({ kind: "boundary", entityId: "bnd-rng", change: "removed" }),
      ]),
    );
  });
});
