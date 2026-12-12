import { z } from "zod";

/** Persist only enough identity to require restoration of the exact source task. */
export const SheetSourceTaskSchema = z.object({
  version: z.literal(1),
  taskId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  selectionHash: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(["sources_only", "sources_plus_web"]),
}).strict();
