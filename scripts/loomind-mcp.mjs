#!/usr/bin/env node
/**
 * Stdio JSON-RPC 2.0 MCP Server entrypoint for Claude Code, GitHub Copilot, and Cursor.
 * Usage:
 *   LOOMIND_API_URL=https://loomind.jeremyxie.com LOOMIND_API_TOKEN=lm_pat_... node scripts/loomind-mcp.mjs
 * Or local file mode (no server required):
 *   LOOMIND_LOCAL_DIR=./my-maps node scripts/loomind-mcp.mjs
 */
import { existsSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { run } from "./loomind-agent/cli.mjs";
import { pitchExporter } from "./loomind-agent/pitch.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CORE_DIST_DIR = resolve(__dirname, "../packages/core/dist");
const AI_DIST_DIR = resolve(__dirname, "../packages/ai/dist");

const WORKSPACE_DIST_SUBPATH_MAP = Object.freeze({
  "@loomind/core": resolve(CORE_DIST_DIR, "index.js"),
  "@loomind/core/ai-content-policy": resolve(CORE_DIST_DIR, "ai-content-policy.js"),
  "@loomind/core/i18n": resolve(CORE_DIST_DIR, "i18n.js"),
  "@loomind/core/model": resolve(CORE_DIST_DIR, "model/index.js"),
  "@loomind/core/loro": resolve(CORE_DIST_DIR, "store/loro-adapter.js"),
  "@loomind/ai": resolve(AI_DIST_DIR, "index.js"),
  "@loomind/ai/intent": resolve(AI_DIST_DIR, "intent.js"),
  "@loomind/ai/quality": resolve(AI_DIST_DIR, "quality.js"),
  "@loomind/ai/mcp": resolve(AI_DIST_DIR, "mcp/server.js"),
});

let workspaceHookRegistered = false;

function registerWorkspaceDistHook() {
  if (workspaceHookRegistered) return;
  if (typeof nodeModule.registerHooks !== "function") return;
  if (!existsSync(WORKSPACE_DIST_SUBPATH_MAP["@loomind/core"]) || !existsSync(WORKSPACE_DIST_SUBPATH_MAP["@loomind/ai/mcp"])) {
    return;
  }
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = WORKSPACE_DIST_SUBPATH_MAP[specifier];
      if (mapped && existsSync(mapped)) {
        return { url: pathToFileURL(mapped).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  workspaceHookRegistered = true;
}

export async function loadMcpDependencies() {
  registerWorkspaceDistHook();
  try {
    const [mcpMod, coreMod, aiMod] = await Promise.all([
      import("@loomind/ai/mcp"),
      import("@loomind/core"),
      import("@loomind/ai"),
    ]);
    const { zipSync } = nodeModule.createRequire(WORKSPACE_DIST_SUBPATH_MAP["@loomind/core"])("fflate");
    const pitch = existsSync(resolve(__dirname, "../packages/editor/dist/pitch/pptx-export.js"))
      ? async (snapshot) => {
        const { createDecisionBriefDelivery } = await import("../packages/editor/dist/chrome/decision-brief.js");
        const { exportPitchV2ToPptx } = await import("../packages/editor/dist/pitch/pptx-export.js");
        return pitchExporter(createDecisionBriefDelivery, exportPitchV2ToPptx)(snapshot);
      } : null;
    return { mcpMod, coreMod, aiMod, zipSync, pitch };
  } catch (error) {
    throw new Error(
      `Failed to load @loomind/core and @loomind/ai. Run "pnpm --filter @loomind/core build && pnpm --filter @loomind/ai build" first. (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
}

export { createLocalDirBackend } from "./loomind-agent/decisions.mjs";
export { createSerializedLineHandler, processJsonRpcLine } from "./loomind-agent/cli.mjs";

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await run(await loadMcpDependencies());
}
