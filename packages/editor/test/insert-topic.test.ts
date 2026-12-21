import { describe, expect, it } from "vitest";
import { createDocument, createMindmapStore, createSheet, createTopic, LocalImmerSyncAdapter } from "@loomind/core";
import { LoroSyncAdapter } from "@loomind/core/loro";
import { insertAndEditTopic } from "../src/canvas/insert-topic.js";

for (const Adapter of [LocalImmerSyncAdapter, LoroSyncAdapter]) {
  describe(`insert and edit with ${Adapter.name}`, () => {
    function setup() {
      const sheet = createSheet("sheet", "Plan", createTopic("root", "Plan"), {
        floatingTopics: [createTopic("loose", "Loose", { floatingPos: { x: 0, y: 100 } })],
      });
      return createMindmapStore(new Adapter(createDocument([sheet])));
    }

    it("selects and starts editing a floating topic immediately after insertion", () => {
      const store = setup();
      expect(insertAndEditTopic(store.getState(), {
        type: "topic/addFloating", sheetId: "sheet", newId: "new", pos: { x: 10, y: 200 },
      })).toBe(true);
      expect(store.getState().getActiveSheet().floatingTopics.map(topic => topic.id)).toEqual(["loose", "new"]);
      expect(store.getState()).toMatchObject({ selectedTopicIds: ["new"], editingTopicId: "new" });
    });

    it("does not select an existing topic when its ID is rejected", () => {
      const store = setup();
      expect(insertAndEditTopic(store.getState(), {
        type: "topic/addChild", sheetId: "sheet", parentId: "root", newId: "loose",
      })).toBe(false);
      expect(store.getState()).toMatchObject({
        lastRejection: { code: "INVALID_COMMAND" }, selectedTopicIds: ["root"], editingTopicId: null,
      });
    });

    it("keeps selection and editing intact when the command is a no-op", () => {
      const store = setup();
      store.getState().selectTopics(["loose"]);
      expect(insertAndEditTopic(store.getState(), {
        type: "topic/addParent", sheetId: "sheet", targetId: "loose", newId: "missing",
      })).toBe(false);
      expect(store.getState()).toMatchObject({ lastRejection: null, selectedTopicIds: ["loose"], editingTopicId: null });
    });
  });
}
