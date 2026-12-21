import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

async function openMap(page: Page) {
  await useLocalFixtures(page);
  const root = createTopic("root", "Plan", { children: [createTopic("first", "First")] });
  const document = createDocument([createSheet("plan", "Plan", root, {
    floatingTopics: [createTopic("loose", "Loose", { floatingPos: { x: 0, y: -180 } })],
  })]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
  await page.goto("/sandbox");
  return page.getByRole("application");
}

for (const source of ["Tab", "Enter", "Control+Enter", "dock", "quick action", "context menu"]) {
  test(`${source} inserts once without stealing focus from the next action`, async ({ page }) => {
    const canvas = await openMap(page);
    const first = canvas.locator('[data-topic-id="first"]');
    const field = canvas.locator(".ProseMirror[contenteditable=true]");
    await first.click();
    await page.keyboard.press("F2");
    await expect(field).toBeFocused();
    await field.press("Escape");
    await expect(first).toBeFocused();
    if (source === "context menu") {
      await first.click({ button: "right" });
      await expect(page.getByRole("menu")).toBeVisible();
    }
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    if (source === "dock") {
      await page.getByRole("toolbar", { name: "Canvas quick actions" }).getByTitle("Insert Sibling Topic (Enter)").click();
    } else if (source === "quick action") {
      await canvas.locator("[data-topic-quick-pill]").getByTitle("Insert Subtopic (Tab)").click();
    } else if (source === "context menu") {
      await page.getByRole("menuitem", { name: "Insert Subtopic (Tab)" }).click();
    } else {
      await page.keyboard.press(source);
    }
    await expect(canvas.getByRole("treeitem")).toHaveCount(4);
    const created = canvas.getByRole("treeitem", { selected: true });
    await expect(created).not.toHaveAttribute("data-topic-id", "first");
    await expect(created.locator(".ProseMirror[contenteditable=true]")).toBeFocused();
    const outside = page.getByRole("button", { name: "Export", exact: true });
    await outside.focus();
    await expect(outside).toBeFocused();
    await page.clock.runFor(80);
    await expect(outside).toBeFocused();
    await expect(field).toHaveCount(0);
    await created.press("F2");
    await expect(field).toBeFocused();
    await field.fill("Inserted");
    await field.press("Enter");
    await expect(created).toContainText("Inserted");
  });
}

test("an unsupported sibling or parent on a floating root keeps keyboard editing available", async ({ page }) => {
  const canvas = await openMap(page);
  const loose = canvas.locator('[data-topic-id="loose"]');
  await loose.click();
  for (const key of ["Enter", "Control+Enter"]) {
    await page.keyboard.press(key);
    await expect(loose).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("treeitem")).toHaveCount(3);
  }
  await page.keyboard.press("F2");
  await expect(loose.locator(".ProseMirror[contenteditable=true]")).toBeFocused();
});
