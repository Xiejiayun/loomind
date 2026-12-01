import { createHash } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { createDocument, createTopic } from "@mindmap/core/model";
import { openFileDialog, useLocalFixtures } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 900 } });

async function expectOutlineOnCard(outline: Locator) {
  await expect.poll(() => outline.evaluate((ring) => {
    const card = ring.parentElement!.querySelector("[data-topic-card]")!;
    const bounds = card.getBoundingClientRect();
    const highlight = ring.getBoundingClientRect();
    return Math.max(...[
      bounds.left - highlight.left, bounds.right - highlight.right,
      bounds.top - highlight.top, bounds.bottom - highlight.bottom,
    ].map(Math.abs));
  })).toBeLessThan(0.1);
  const radii = await outline.evaluate((ring) => [
    getComputedStyle(ring).borderRadius,
    getComputedStyle(ring.parentElement!.querySelector("[data-topic-card]")!).borderRadius,
  ]);
  expect(radii[0]).toBe(radii[1]);
}

async function expectConnectorAtOutline(page: Page, outline: Locator, side: "left" | "right") {
  await expect.poll(async () => {
    const bounds = await outline.boundingBox();
    if (!bounds) return Infinity;
    const end = { x: side === "left" ? bounds.x : bounds.x + bounds.width, y: bounds.y + bounds.height / 2 };
    return page.locator('[data-layer="tree-edges"] > path').evaluateAll((paths, end) =>
      Math.min(...paths.map((element) => {
        const path = element as SVGPathElement;
        const point = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!);
        return Math.hypot(point.x - end.x, point.y - end.y);
      })), end);
  }).toBeLessThan(0.5);
}

for (const paletteId of ["midnight-neon", "xmind-rainbow"] as const) {
  test(`image card highlights meet connectors in ${paletteId}`, async ({ page }) => {
    await useLocalFixtures(page);
    await page.goto("/try");
    const doc = createDocument();
    doc.theme.paletteId = paletteId;
    doc.theme.skeletonId = "classic-cards";
    const imageBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="125"><rect width="180" height="125" fill="#22d3ee"/></svg>');
    doc.assets["highlight-image"] = {
      resourceId: "highlight-image", mimeType: "image/svg+xml", width: 180, height: 125,
      dataBase64: imageBytes.toString("base64"), sha256: createHash("sha256").update(imageBytes).digest("hex"),
    };
    doc.sheets[0].rootTopic.style = { lineKind: "bezier" };
    const cases = [
      { id: "image-right", direction: "right", shape: "capsule", strokeWidth: 0, width: 180, height: 125 },
      { id: "image-left", direction: "left", shape: "rounded", strokeWidth: 1.5, width: 80, height: 55 },
      { id: "image-pill", direction: "right", shape: "pill", strokeWidth: 8, width: 120, height: 85 },
    ] as const;
    doc.sheets[0].rootTopic.children = cases.map(({ id, direction, shape, strokeWidth, width, height }) =>
      createTopic(id, id, { direction, shape, style: { strokeWidth, fillColor: "#22D3EE38" },
        image: { resourceId: "highlight-image", width, height, pos: "top" } }));
    const dialog = await openFileDialog(page, "Import");
    page.once("dialog", confirmation => confirmation.accept());
    await dialog.locator("input[type=file]").setInputFiles({
      name: "node-highlight.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
    });
    await expect(dialog).toBeHidden();

    for (const entry of cases) {
      const topic = page.locator(`[data-topic-id="${entry.id}"]`);
      await expect(topic.locator("img")).toBeVisible();
      await topic.hover();
      const hover = topic.locator("[data-hover-ring]");
      await expect(hover).toHaveCSS("opacity", "1");
      await expectOutlineOnCard(hover);
      await expectConnectorAtOutline(page, hover, entry.direction === "right" ? "left" : "right");

      await topic.click();
      const selected = topic.locator('[data-selection-ring="selected"]');
      await expectOutlineOnCard(selected);
      await expectConnectorAtOutline(page, selected, entry.direction === "right" ? "left" : "right");
    }
  });
}
