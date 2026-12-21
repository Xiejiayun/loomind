import { findTopicLocation, type MindmapCommand, type MindmapStoreState } from "@loomind/core";

export function insertAndEditTopic(
  state: MindmapStoreState,
  command: Extract<MindmapCommand, { newId: string }>,
): boolean {
  if (state.dispatch(command)) return false;
  const sheet = state.getActiveSheet();
  if (sheet.id !== command.sheetId || !findTopicLocation(sheet, command.newId)) return false;
  state.selectTopics([command.newId]);
  state.setEditingTopicId(command.newId);
  return true;
}
