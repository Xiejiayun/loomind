import { describe, expect, it } from "vitest";
import {
  computeSheetLayout,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  SKELETON_LIST,
  type LayoutBox,
  type MindmapLayoutResult,
  type MindmapStructure,
  type MindmapTopic,
} from "../src/index.js";

const ALL_STRUCTURES: MindmapStructure[] = [
  "mindmap",
  "logic",
  "org",
  "brace",
  "indented",
  "timeline",
  "fishbone",
  "treeTable",
  "matrix",
];

function intersects(a: LayoutBox, b: LayoutBox): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function findNodeOverlaps(layout: MindmapLayoutResult): string[] {
  const list = Array.from(layout.nodes.values());
  const collisions: string[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (intersects(list[i].box, list[j].box)) {
        collisions.push(`${list[i].id} overlaps ${list[j].id}`);
      }
    }
  }
  return collisions;
}

function findTimelineSpineCollisions(layout: MindmapLayoutResult, timelineRoot: MindmapTopic): string[] {
  const spineEdge = layout.edges.find((e) => e.id === `spine:${timelineRoot.id}`);
  if (!spineEdge?.bounds) return [];
  const spineBox = spineEdge.bounds;
  const collisions: string[] = [];
  for (const node of layout.nodes.values()) {
    if (node.id === timelineRoot.id) continue;
    if (intersects(node.box, spineBox)) {
      collisions.push(`${node.id} overlaps timeline spine ${timelineRoot.id}`);
    }
  }
  return collisions;
}

describe("mixed per-branch layout overlap prevention", () => {
  it("keeps a timeline branch completely clear of sibling branches and callouts (reproducing reported mixed map)", () => {
    const timelineBranch = createTopic("b-timeline", "职务变动时间线", {
      structure: "timeline",
      children: [
        createTopic("m1", "11月11日｜辞任生效", {
          subtitle: "董事会接受黄仁勋辞去总裁、CEO 和董事职务；11月12日对外公告。",
          provenance: { origin: "source", citations: [] },
        }),
        createTopic("m2", "11月22日｜董事会决定复任", {
          subtitle: "董事会一致同意恢复黄仁勋的三项职务，次日公告。",
          markers: ["star"],
          provenance: { origin: "source", citations: [] },
        }),
        createTopic("m3", "12月3日｜以 CEO 身份出席听证", {
          subtitle: "出席美国参议院银行委员会听证会，议题涉及芯片出口管制。",
          callout: { id: "co-m3", title: createRichText("听证会可作为公开履职的旁证；职务生效日期仍应以公司文件为准。") },
          provenance: { origin: "source", citations: [] },
        }),
        createTopic("m4", "12月9日｜英伟达补交季报", {
          subtitle: "季报摘要涉及监管调查与复任后的薪酬安排。",
          provenance: { origin: "source", citations: [] },
        }),
      ],
    });

    const sibling2 = createTopic("b-comp", "复任后的管理与薪酬", {
      children: [
        createTopic("c1", "克雷斯继续担任财务长", {
          subtitle: "临时 CEO 交接结束；克雷斯继续担任执行副总裁兼财务长。",
          provenance: { origin: "source", citations: [] },
        }),
        createTopic("c2", "区分基本薪资与股权估值", {
          subtitle: "摘要称，复任后至英伟达 2028 财年末，年度基本薪资为 1 美元。",
          note: { format: "markdown", text: "补充说明" },
          provenance: { origin: "source", citations: [] },
        }),
      ],
    });

    const sibling3 = createTopic("b-risk", "未决事项与误读风险", {
      children: [
        createTopic("r1", "调查尚无公开结论", {
          subtitle: "季报摘要提及涉及 Megaspeed 和出口管制合规等事项的监管调查。",
          callout: { id: "co-r1", title: createRichText("复任不代表调查结束；披露调查也不等于监管机构已认定违规。") },
          provenance: { origin: "source", citations: [] },
        }),
        createTopic("r2", "再次辞职尚未获官方证实", {
          subtitle: "所给材料中的媒体报道标题，不足以更新复任后的职务状态。",
          provenance: { origin: "source", citations: [] },
        }),
      ],
    });

    const sibling4 = createTopic("b-next", "后续核验条件", {
      children: [
        createTopic("n1", "何时更新职务状态", {
          subtitle: "找到复任之后发布的新任免文件，并核对生效日期及涉及的具体职务。",
          markers: ["star"],
        }),
        createTopic("n2", "何时更新调查结论", {
          subtitle: "区分公司披露与监管机构决定；看到明确的结案或执法文件后，再更新调查状态。",
        }),
      ],
    });

    const root = createTopic("root", "黄仁勋辞任与复任进展", {
      subtitle: "材料截至 2026 年 12 月 10 日：检索摘要指向已复任，未见新的官方辞职公告。",
      provenance: { origin: "source", citations: [] },
      children: [timelineBranch, sibling2, sibling3, sibling4],
    });

    for (const { id: skeletonId } of SKELETON_LIST) {
      for (const spacing of ["compact", "balanced", "spacious"] as const) {
        for (const rootStructure of ["logic", "mindmap"] as const) {
          const doc = createDocument(
            [
              createSheet("s1", "Mixed Timeline", root, {
                structure: rootStructure,
                direction: rootStructure === "logic" ? "leftRight" : "bilateral",
                spacing,
              }),
            ],
            { skeletonId },
          );
          const layout = computeSheetLayout(doc);
          expect(
            findNodeOverlaps(layout),
            `Expected zero overlaps in ${rootStructure}/${skeletonId}/${spacing}`,
          ).toEqual([]);
          expect(
            findTimelineSpineCollisions(layout, timelineBranch),
            `Expected timeline spine clear in ${rootStructure}/${skeletonId}/${spacing}`,
          ).toEqual([]);
        }
      }
    }
  });

  it.each(["logic", "mindmap", "org", "brace", "indented", "timeline", "matrix"] as const)(
    "keeps every child branch structure override non-overlapping inside a %s sheet",
    (parentStructure) => {
      const children: MindmapTopic[] = ALL_STRUCTURES.map((childStructure, idx) =>
        createTopic(`branch-${idx}-${childStructure}`, `Branch ${idx + 1} (${childStructure})`, {
          structure: childStructure,
          subtitle: "Branch summary line for realistic multi-line box sizing.",
          children: [
            createTopic(`b${idx}-c1`, "First item with detail", {
              subtitle: "Detail text line 1\nDetail text line 2",
              callout: idx % 3 === 0 ? { id: `co-${idx}`, title: createRichText("Key caveat for this branch") } : undefined,
              children: [
                createTopic(`b${idx}-c1-g1`, "Nested leaf A"),
                createTopic(`b${idx}-c1-g2`, "Nested leaf B"),
              ],
            }),
            createTopic(`b${idx}-c2`, "Second item"),
            createTopic(`b${idx}-c3`, "Third item", {
              subtitle: "Additional context for sibling spacing verification",
            }),
          ],
        }),
      );

      const root = createTopic("root", `Root (${parentStructure})`, { children });
      const doc = createDocument([
        createSheet("s1", "Hybrid Sheet", root, {
          structure: parentStructure,
          direction: parentStructure === "logic" ? "leftRight" : "bilateral",
        }),
      ]);

      const layout = computeSheetLayout(doc);
      expect(findNodeOverlaps(layout)).toEqual([]);
    },
  );

  it("expands a left-side timeline branch cleanly to the left without crossing the root or sibling branches", () => {
    const leftTimeline = createTopic("left-tl", "左侧时间线", {
      direction: "left",
      structure: "timeline",
      children: [
        createTopic("lt-1", "阶段一", { subtitle: "起始里程碑" }),
        createTopic("lt-2", "阶段二", { subtitle: "中期评审" }),
        createTopic("lt-3", "阶段三", { subtitle: "最终交付" }),
      ],
    });
    const leftSibling = createTopic("left-sib", "左侧常规分支", {
      direction: "left",
      children: [createTopic("ls-1", "子项 A"), createTopic("ls-2", "子项 B")],
    });
    const rightBranch = createTopic("right-b", "右侧常规分支", {
      direction: "right",
      children: [createTopic("rb-1", "子项 1"), createTopic("rb-2", "子项 2")],
    });

    const root = createTopic("root", "双向混合导图", {
      children: [rightBranch, leftTimeline, leftSibling],
    });
    const doc = createDocument([
      createSheet("s1", "Bilateral Timeline", root, {
        structure: "mindmap",
        direction: "bilateral",
      }),
    ]);

    const layout = computeSheetLayout(doc);
    expect(findNodeOverlaps(layout)).toEqual([]);
    expect(findTimelineSpineCollisions(layout, leftTimeline)).toEqual([]);

    const rootNode = layout.nodes.get("root")!;
    const tlNode = layout.nodes.get("left-tl")!;
    for (const id of ["lt-1", "lt-2", "lt-3"]) {
      const mNode = layout.nodes.get(id)!;
      expect(mNode.box.x + mNode.box.width).toBeLessThan(tlNode.box.x);
      expect(mNode.box.x + mNode.box.width).toBeLessThan(rootNode.box.x);
    }
  });

  it("handles deeply nested mixed layouts (logic -> timeline -> org / matrix) with zero overlaps", () => {
    const deepTimeline = createTopic("tl", "项目阶段", {
      structure: "timeline",
      children: [
        createTopic("p1", "设计阶段", {
          structure: "org",
          children: [
            createTopic("p1-a", "架构评审"),
            createTopic("p1-b", "接口规范"),
          ],
        }),
        createTopic("p2", "评估矩阵", {
          structure: "matrix",
          children: [
            createTopic("p2-a", "收益", { children: [createTopic("p2-a1", "性能提升")] }),
            createTopic("p2-b", "风险", { children: [createTopic("p2-b1", "迁移成本")] }),
          ],
        }),
        createTopic("p3", "上线回顾", {
          children: [createTopic("p3-a", "灰度放量"), createTopic("p3-b", "复盘归档")],
        }),
      ],
    });

    const sibling = createTopic("other", "并行工作流", {
      structure: "treeTable",
      children: [
        createTopic("tt-1", "监控告警", { children: [createTopic("tt-1a", "SLO 指标")] }),
        createTopic("tt-2", "容量规划", { children: [createTopic("tt-2a", "峰值压测")] }),
      ],
    });

    const root = createTopic("root", "混合嵌套验证", {
      children: [deepTimeline, sibling],
    });
    const doc = createDocument([
      createSheet("s1", "Nested Hybrid", root, { structure: "logic", direction: "leftRight" }),
    ]);

    const layout = computeSheetLayout(doc);
    expect(findNodeOverlaps(layout)).toEqual([]);
    expect(findTimelineSpineCollisions(layout, deepTimeline)).toEqual([]);
  });

  it("reserves width for provenance badge even when citations array is empty", () => {
    const plain = createTopic("plain", "同长度标题");
    const withSrc = createTopic("src", "同长度标题", {
      provenance: { origin: "source", citations: [] },
    });
    const doc = createDocument([
      createSheet("s1", "Badge Width", createTopic("root", "Root", { children: [plain, withSrc] })),
    ]);

    const layout = computeSheetLayout(doc);
    expect(layout.nodes.get("src")!.contentBox.width).toBeGreaterThan(
      layout.nodes.get("plain")!.contentBox.width + 20,
    );
  });

  it("preserves non-overlapping layout for fishbone with mixed child structures", () => {
    const root = createTopic("root", "根因分析", {
      children: [
        createTopic("rib-1", "人员与流程", {
          children: [
            createTopic("g1", "审批链路", {
              structure: "org",
              children: [createTopic("g1-a", "初审"), createTopic("g1-b", "终审")],
            }),
            createTopic("g2", "交接记录", {
              subtitle: "交接清单不完整导致重复返工",
            }),
          ],
        }),
        createTopic("rib-2", "系统与工具", {
          children: [
            createTopic("g3", "数据同步", {
              structure: "indented",
              children: [createTopic("g3-a", "延迟告警"), createTopic("g3-b", "重试策略")],
            }),
          ],
        }),
      ],
    });

    const doc = createDocument([
      createSheet("s1", "Fishbone Mixed", root, { structure: "fishbone" }),
    ]);
    const layout = computeSheetLayout(doc);
    expect(findNodeOverlaps(layout)).toEqual([]);
  });

  it("keeps deep mixed-layout branches (nested inside logic children) completely clear of uncle branches", () => {
    const root = createTopic("root", "项目全貌", {
      children: [
        createTopic("b1", "阶段规划", {
          children: [
            createTopic("b1-tl", "关键节点", {
              structure: "timeline",
              children: [
                createTopic("t1", "M1 需求冻结", { subtitle: "评审通过并锁定范围" }),
                createTopic("t2", "M2 联调上线", { subtitle: "完成灰度验证与监控接入" }),
                createTopic("t3", "M3 复盘沉淀", { subtitle: "输出架构演进文档" }),
              ],
            }),
            createTopic("b1-note", "里程碑约束", {
              subtitle: "关键路径延期超过 2 天自动升级风险等级",
            }),
          ],
        }),
        createTopic("b2", "职责分工", {
          children: [
            createTopic("b2-org", "组织矩阵", {
              structure: "org",
              children: [
                createTopic("o1", "前端组"),
                createTopic("o2", "后端组"),
                createTopic("o3", "质量组"),
              ],
            }),
          ],
        }),
        createTopic("b3", "风险对照", {
          structure: "matrix",
          children: [
            createTopic("mx1", "技术风险", { children: [createTopic("mx1-a", "缓存击穿")] }),
            createTopic("mx2", "进度风险", { children: [createTopic("mx2-a", "依赖外部审批")] }),
          ],
        }),
      ],
    });

    for (const direction of ["leftRight", "rightLeft", "bilateral"] as const) {
      for (const branchOrder of [undefined, "clockwise"] as const) {
        const doc = createDocument([
          createSheet("s1", "Deep Mixed", root, {
            structure: direction === "bilateral" ? "mindmap" : "logic",
            direction,
            branchOrder,
          }),
        ]);
        const layout = computeSheetLayout(doc);
        expect(findNodeOverlaps(layout), `Deep mixed ${direction}/${branchOrder}`).toEqual([]);
      }
    }
  });

  it("staggers horizontal timeline milestones compactly and extends the spine past the outermost milestone", () => {
    const timelineBranch = createTopic("tl-days", "五日行程", {
      structure: "timeline",
      children: [
        createTopic("d1", "第1天｜故宫与中轴线", { subtitle: "天安门广场 → 故宫 → 景山公园" }),
        createTopic("d2", "第2天｜天坛与前门", { subtitle: "上午看祈年殿，下午逛前门和大栅栏" }),
        createTopic("d3", "第3天｜八达岭长城", { subtitle: "市区 → 八达岭长城 → 市区，单独留一天" }),
        createTopic("d4", "第4天｜颐和园与圆明园", { subtitle: "颐和园是主线，圆明园看兴趣和体力再加" }),
        createTopic("d5", "第5天｜什刹海与胡同", { subtitle: "什刹海 → 烟袋斜街 → 鼓楼周边，按返程时间截短" }),
      ],
    });
    const root = createTopic("root", "北京五日经典路线", { children: [timelineBranch] });

    for (const direction of ["leftRight", "rightLeft"] as const) {
      const doc = createDocument([
        createSheet("s1", `Timeline ${direction}`, root, {
          structure: "logic",
          direction,
          spacing: "balanced",
        }),
      ]);
      const layout = computeSheetLayout(doc);
      expect(findNodeOverlaps(layout)).toEqual([]);
      expect(findTimelineSpineCollisions(layout, timelineBranch)).toEqual([]);

      const spine = layout.edges.find((e) => e.id === "spine:tl-days");
      expect(spine?.bounds).toBeDefined();
      const spineMinX = spine!.bounds!.x;
      const spineMaxX = spine!.bounds!.x + spine!.bounds!.width;

      const milestones = ["d1", "d2", "d3", "d4", "d5"].map((id) => layout.nodes.get(id)!);
      const stems = ["d1", "d2", "d3", "d4", "d5"].map((id) => {
        const edge = layout.edges.find((e) => e.id === `e:tl-days->${id}`)!;
        return Number(edge.svgPath.match(/^M ([\d.-]+)/)?.[1]);
      });

      // Every milestone card (including the outermost one) stays inside the spine span
      for (const m of milestones) {
        if (direction === "leftRight") {
          expect(spineMaxX).toBeGreaterThan(m.box.x + m.box.width);
        } else {
          expect(spineMinX).toBeLessThan(m.box.x);
        }
      }

      // Chronological stem order is strictly monotonic along the timeline direction
      for (let i = 1; i < stems.length; i++) {
        if (direction === "leftRight") {
          expect(stems[i]).toBeGreaterThan(stems[i - 1]);
        } else {
          expect(stems[i]).toBeLessThan(stems[i - 1]);
        }
      }

      // Alternating above/below milestones stagger more compactly than stacking every card sequentially
      const sumWidths = milestones.reduce((acc, m) => acc + m.box.width, 0);
      const span =
        Math.max(...milestones.map((m) => m.box.x + m.box.width)) -
        Math.min(...milestones.map((m) => m.box.x));
      expect(span).toBeLessThan(sumWidths);
    }
  });

  it("extends vertical timeline spines (topDown & bottomUp) past the outermost milestone cleanly", () => {
    const root = createTopic("root", "项目里程碑", {
      children: [
        createTopic("v1", "阶段一", { subtitle: "需求调研与架构设计\n关键风险梳理" }),
        createTopic("v2", "阶段二", { subtitle: "核心功能研发与联调" }),
        createTopic("v3", "阶段三", { subtitle: "灰度发布与复盘总结\n沉淀长期维护手册" }),
      ],
    });

    for (const direction of ["topDown", "bottomUp"] as const) {
      const doc = createDocument([
        createSheet("s1", `Vertical ${direction}`, root, {
          structure: "timeline",
          direction,
          spacing: "balanced",
        }),
      ]);
      const layout = computeSheetLayout(doc);
      expect(findNodeOverlaps(layout)).toEqual([]);
      expect(findTimelineSpineCollisions(layout, root)).toEqual([]);

      const spine = layout.edges.find((e) => e.id === "spine:root");
      expect(spine?.bounds).toBeDefined();
      const spineMinY = spine!.bounds!.y;
      const spineMaxY = spine!.bounds!.y + spine!.bounds!.height;

      const milestones = ["v1", "v2", "v3"].map((id) => layout.nodes.get(id)!);
      for (const m of milestones) {
        if (direction === "topDown") {
          expect(spineMaxY).toBeGreaterThan(m.box.y + m.box.height);
        } else {
          expect(spineMinY).toBeLessThan(m.box.y);
        }
      }
    }
  });
});
