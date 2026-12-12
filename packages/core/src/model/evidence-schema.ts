import { z } from "zod";

const digest = z.string().regex(/^[a-f0-9]{64}$/, "Expected a full SHA-256 digest");
const sourceId = z.string().min(1).max(64);

export const EvidenceSourceRefSchema = z.object({
  citationId: z.string().min(1).max(80),
  sourceId,
  versionId: sourceId,
  passageId: sourceId,
});

export const EvidenceBindingSchema = z.object({
  version: z.literal(1),
  contentHash: digest,
  citationsHash: digest,
  contextHash: digest,
  kind: z.enum(["generated", "reviewed"]),
  sources: z.array(EvidenceSourceRefSchema).max(12).optional(),
  reviewedAt: z.string().datetime({ offset: true }).max(64).optional(),
}).superRefine((value, ctx) => {
  if ((value.kind === "reviewed") !== Boolean(value.reviewedAt)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reviewedAt"], message: "Only an explicit review has a review time" });
  }
  const ids = value.sources?.map((source) => source.citationId) ?? [];
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sources"], message: "Source mappings must have unique citation IDs" });
  }
});
