import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { openFileDialog, useLocalFixtures } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1600, height: 1000 } });

function fishboneDocument() {
  const headings = ["比较范围与证据", "直接竞品候选：争夺导图生成与编辑", "间接替代品：用不同方式完成同一任务", "Loomind 当前功能"];
  const root = createTopic("fish-head", "Loomind 竞品分析", {
    children: headings.map((title, rib) => createTopic(`rib-${rib}`, title, {
      children: [
        createTopic(`cause-${rib}-0`, "先生成初稿，再围绕结果持续修改和补充证据", {
          subtitle: "用户直接提出中文分析问题，即可获得分层结果，再基于原有结构继续完善。需要核对资料来源、协作流程和导出结果。",
        }),
        createTopic(`cause-${rib}-1`, "已观察：生成结构化初稿"),
        createTopic(`cause-${rib}-2`, "待验证的短板：初稿之后是否仍然省时，需要实际比较编辑与协作流程", {
          subtitle: "用同一份中文资料和提示词测试工具，记录清理结构、移动分支、补充证据和交付结果所需的时间。完整保留上下文与资料来源，避免只比较第一次生成的速度。",
        }),
      ],
    })),
  });
  return createDocument([createSheet("fishbone", "竞品分析", root, { structure: "fishbone" })], {
    skeletonId: "editorial-underline", paletteId: "xmind-rainbow", handdrawn: true,
  });
}

async function expectClearFishbone(page: Page) {
  const cards = page.getByRole("application").getByRole("treeitem");
  await expect(cards).toHaveCount(17);
  await expect.poll(() => cards.evaluateAll((elements) => {
    const boxes = elements.map(element => {
      const { x, y, width, height } = element.querySelector("[data-topic-card]")!.getBoundingClientRect();
      return { id: element.getAttribute("data-topic-id")!, x, y, width, height };
    });
    const head = boxes.find(box => box.id === "fish-head")!;
    const spineY = head.y + head.height / 2;
    const collisions: string[] = [];
    for (const box of boxes) {
      if (box.id === head.id) continue;
      const above = Number(box.id.split("-")[1]) % 2 === 0;
      if (above ? box.y + box.height >= spineY - 1 : box.y <= spineY + 1) collisions.push(`${box.id}: spine`);
    }
    for (let first = 0; first < boxes.length; first++) {
      for (let second = first + 1; second < boxes.length; second++) {
        const a = boxes[first], b = boxes[second];
        if (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y) {
          collisions.push(`${a.id}: ${b.id}`);
        }
      }
    }
    return collisions;
  }), { message: "Fishbone text cards must clear the spine and each other" }).toEqual([]);
}

test("long fishbone titles and summaries clear the spine at every spacing", async ({ page }, testInfo) => {
  await useLocalFixtures(page);
  await page.goto("/try");
  const importing = await openFileDialog(page, "Import");
  page.once("dialog", dialog => dialog.accept());
  await importing.locator("input[type=file]").setInputFiles({
    name: "fishbone.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fishboneDocument())),
  });
  await expect(importing).toBeHidden();
  if (await page.getByRole("complementary", { name: "AI Chat Assistant" }).isVisible()) {
    await page.getByRole("button", { name: "AI Chat", exact: true }).click();
  }
  if (!await page.getByRole("tab", { name: "Canvas", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "Format", exact: true }).click();
  }
  await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  for (const spacing of ["Balanced", "Compact", "Spacious"]) {
    await page.getByRole("button", { name: spacing, exact: true }).click();
    await page.getByTitle("Fit to view (Ctrl+0)", { exact: true }).click();
    await expectClearFishbone(page);
    await page.screenshot({ path: testInfo.outputPath(`fishbone-${spacing.toLowerCase()}.png`) });
  }
});
