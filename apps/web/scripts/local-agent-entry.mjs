import { zipSync } from "fflate";
import * as coreMod from "../../../packages/core/src/index.ts";
import * as mcpMod from "../../../packages/ai/src/mcp/server.ts";
import { AiSafeCommandSchema, sanitizeAiSafeCommands, serializeAiContext } from "../../../packages/ai/src/protocol.ts";
import { buildAiProposals, prepareAiProposalsBatch, applyPreparedAiProposalsBatch } from "../../../packages/ai/src/proposals.ts";
import { createDecisionBriefDelivery } from "../../../packages/editor/src/chrome/decision-brief.ts";
import { exportPitchV2ToPptx } from "../../../packages/editor/src/pitch/pptx-export.ts";
import { pitchExporter } from "../../../scripts/loomind-agent/pitch.mjs";
import { run } from "../../../scripts/loomind-agent/cli.mjs";

await run({
  coreMod, mcpMod, zipSync, pitch: pitchExporter(createDecisionBriefDelivery, exportPitchV2ToPptx),
  aiMod: { AiSafeCommandSchema, sanitizeAiSafeCommands, serializeAiContext, buildAiProposals, prepareAiProposalsBatch, applyPreparedAiProposalsBatch },
});
