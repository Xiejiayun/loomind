CREATE INDEX IF NOT EXISTS mindmap_crdt_updates_map_room_seq
  ON mindmap_crdt_updates (mindmap_id, room, seq ASC);
