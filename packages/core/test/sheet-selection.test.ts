import { describe, expect, it } from "vitest";
import { createDocument, createMindmapStore, createSheet, createTopic, LocalImmerSyncAdapter } from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

const first = createSheet("one", "First", createTopic("root-one", "First", {
  children: [createTopic("child", "Child")],
}));
const second = createSheet("two", "Second", createTopic("root-two", "Second"));

describe.each([
  { name: "local", Adapter: LocalImmerSyncAdapter },
  { name: "Loro", Adapter: LoroSyncAdapter },
])("$name active sheet selection", ({ Adapter }) => {
  it("publishes the new sheet and its root together on add, undo, redo and removal", () => {
    const store = createMindmapStore(new Adapter(createDocument([first])));
    const actions = store.getState();
    actions.selectTopics(["child"]);
    actions.setEditingTopicId("child");
    actions.setDrillRootId("child");
    const stale: string[] = [];
    store.subscribe((state, previous) => {
      if (state.doc.activeSheetId !== previous.doc.activeSheetId && state.selectedTopicIds[0] !== state.getActiveSheet().rootTopic.id) {
        stale.push(state.doc.activeSheetId);
      }
    });
    actions.dispatch({ type: "sheet/add", sheet: second });
    expect(store.getState()).toMatchObject({ selectedTopicIds: ["root-two"], editingTopicId: null, drillRootId: null });
    actions.undo();
    expect(store.getState().selectedTopicIds).toEqual(["root-one"]);
    actions.redo();
    expect(store.getState().selectedTopicIds).toEqual(["root-two"]);
    actions.selectRelationship("link");
    actions.dispatch({ type: "sheet/remove", sheetId: "two" });
    expect(store.getState()).toMatchObject({ selectedTopicIds: ["root-one"], selectedRelationshipId: null });
    expect(stale).toEqual([]);
  });

  it("clears sheet-specific state on switch but preserves explicit navigation on subsequent edits", () => {
    const store = createMindmapStore(new Adapter(createDocument([first, second])));
    const actions = store.getState();
    actions.selectBoundary("boundary");
    actions.dispatch({ type: "sheet/switch", sheetId: "two" });
    expect(store.getState()).toMatchObject({ selectedTopicIds: ["root-two"], selectedBoundaryId: null });
    actions.dispatch({ type: "sheet/switch", sheetId: "one" });
    actions.selectTopics(["child"]);
    actions.dispatch({ type: "sheet/rename", sheetId: "one", title: "Updated" });
    expect(store.getState().selectedTopicIds).toEqual(["child"]);
  });
});
