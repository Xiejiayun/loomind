import { z } from "zod";
import { sanitizeSafeHref } from "./svg-safety.js";

export const TopicCitationSchema = z.object({
  id: z.string().min(1).max(80),
  sourceName: z.string().min(1).max(200),
  sourceKind: z.enum(["pdf", "web", "text", "search"]),
  locator: z.string().max(120).optional(),
  quote: z.string().max(2000).optional(),
  url: z
    .string()
    .refine((val) => sanitizeSafeHref(val) !== null, "Citation URL must use http, https, or mailto")
    .optional(),
  page: z.number().int().positive().max(100_000).optional(),
  paragraph: z.number().int().positive().max(1_000_000).optional(),
  firstLine: z.number().int().positive().max(10_000_000).optional(),
  lastLine: z.number().int().positive().max(10_000_000).optional(),
});
