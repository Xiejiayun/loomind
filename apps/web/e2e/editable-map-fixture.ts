import { expect, type Page } from "@playwright/test";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { LIVE_HEADER } from "../src/drafts/shared.js";
import { documentFromTopic } from "../src/outline.js";
import { useWorkspaceFixtures } from "./fixtures.js";

export async function useEditableMapFixture(page: Page, title: string, revision = 1) {
  const map = { id: crypto.randomUUID(), title, revision, updatedAt: "2026-01-01T00:00:00Z" };
  const document = documentFromTopic(title);
  const snapshot = new LoroSyncAdapter(document).exportSnapshot();
  const checkpoint = { room: crypto.randomUUID(), cursor: 0, snapshot: Buffer.from(snapshot).toString("base64") };
  await useWorkspaceFixtures(page, { maps: [{ ...map, access: "owner", workspaceId: null }] });
  await page.route(`**/api/mindmaps/${map.id}`, async (route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.fallback();
    const live = (await request.headerValue(LIVE_HEADER)) !== null;
    return route.fulfill({ json: { revision, document, ...(live ? { checkpoint } : {}) } });
  });
  return {
    ...map,
    document,
    async open() {
      await page.goto(`/app/mindmaps/${map.id}`);
      const canvas = page.getByRole("application");
      await expect(canvas).toBeVisible();
      await expect(canvas.getByText(title, { exact: true }).first()).toBeVisible();
    },
  };
}
