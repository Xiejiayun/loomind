#!/usr/bin/env node
/**
 * Stdio JSON-RPC 2.0 MCP Server entrypoint for Claude Code, GitHub Copilot, and Cursor.
 * Usage:
 *   LOOMIND_API_URL=https://loomind.jeremyxie.com LOOMIND_API_TOKEN=lm_pat_... node scripts/loomind-mcp.mjs
 * Or local file mode (no server required):
 *   LOOMIND_LOCAL_DIR=./my-maps node scripts/loomind-mcp.mjs
 */
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
    return { mcpMod, coreMod, aiMod };
  } catch (error) {
    throw new Error(
      `Failed to load @loomind/core and @loomind/ai. Run "pnpm --filter @loomind/core build && pnpm --filter @loomind/ai build" first. (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
}

const VALID_MAP_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const VALID_STRUCTURES = new Set([
  "mindmap",
  "logic",
  "org",
  "brace",
  "indented",
  "timeline",
  "fishbone",
  "treeTable",
  "matrix",
]);

function assertValidMapId(id) {
  if (typeof id !== "string" || !VALID_MAP_ID.test(id)) {
    throw new Error(`Invalid mapId "${String(id)}". Expected 1-128 ASCII letters, digits, '_' or '-' starting with alphanumeric.`);
  }
  return id;
}

function writeFileAtomic(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, targetPath);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup of temp file
    }
    throw error;
  }
}

export function createLocalDirBackend(dir, deps) {
  const {
    createDocument,
    createSheet,
    createTopic,
    exportToMarkdown,
    importFromMarkdown,
    LocalImmerSyncAdapter,
    MindmapDocumentSchema,
    richTextToPlainText,
  } = deps.coreMod;
  const { applyAiCommandsDetailed, AiSafeCommandSchema, serializeAiContext } = deps.aiMod;

  const baseDir = resolve(dir);
  mkdirSync(baseDir, { recursive: true });
  const revisions = new Map();

  const fileFor = (id) => {
    const safeId = assertValidMapId(id);
    const full = resolve(baseDir, `${safeId}.loomind.json`);
    const rel = relative(baseDir, full);
    if (!rel || rel.startsWith("..") || rel.includes("/") || rel.includes("\\")) {
      throw new Error(`Resolved path escapes local map directory for mapId "${safeId}".`);
    }
    return full;
  };
  const loadDoc = (id) => MindmapDocumentSchema.parse(JSON.parse(readFileSync(fileFor(id), "utf8")));
  const getRevision = (id) => revisions.get(id) ?? 1;

  return {
    async listMaps() {
      return readdirSync(baseDir)
        .filter((f) => f.endsWith(".loomind.json"))
        .map((f) => {
          const id = basename(f, ".loomind.json");
          if (!VALID_MAP_ID.test(id)) return null;
          try {
            const doc = loadDoc(id);
            return { id, title: richTextToPlainText(doc.sheets[0].rootTopic.title) || id, revision: getRevision(id) };
          } catch {
            return { id, title: id, revision: getRevision(id) };
          }
        })
        .filter(Boolean);
    },
    async readMap(mapId) {
      const safeId = assertValidMapId(mapId);
      const doc = loadDoc(safeId);
      const title = richTextToPlainText(doc.sheets[0].rootTopic.title) || safeId;
      return { id: safeId, title, revision: getRevision(safeId), document: doc, outline: serializeAiContext(doc, doc.activeSheetId, null) };
    },
    async createMap(input) {
      const id = crypto.randomUUID();
      const rawTitle = typeof input.title === "string" && input.title.trim() ? input.title.trim() : "Untitled Mind Map";
      const doc = input.outlineMarkdown?.trim()
        ? importFromMarkdown(input.outlineMarkdown)
        : createDocument([createSheet("sheet-1", rawTitle, createTopic("root", rawTitle))]);
      if (input.structure) {
        if (!VALID_STRUCTURES.has(input.structure)) {
          throw new Error(`Unsupported mindmap structure: ${String(input.structure)}`);
        }
        doc.sheets[0].structure = input.structure;
      }
      doc.sheets[0].title = rawTitle;
      MindmapDocumentSchema.parse(doc);
      writeFileAtomic(fileFor(id), JSON.stringify(doc, null, 2));
      revisions.set(id, 1);
      return { id, title: rawTitle, revision: 1 };
    },
    async applyCommands(mapId, ops) {
      const safeId = assertValidMapId(mapId);
      const doc = loadDoc(safeId);
      const parsedOps = ops.map((op) => AiSafeCommandSchema.parse(op));
      const adapter = new LocalImmerSyncAdapter(doc);
      const report = applyAiCommandsDetailed(adapter, doc.activeSheetId, parsedOps, `mcp-local:${Date.now()}`, "en");
      const next = MindmapDocumentSchema.parse(adapter.getDocument());
      writeFileAtomic(fileFor(safeId), JSON.stringify(next, null, 2));
      const nextRev = getRevision(safeId) + 1;
      revisions.set(safeId, nextRev);
      return { revision: nextRev, appliedCount: report.appliedCount, summary: `Applied ${report.appliedCount} ops locally.` };
    },
    async readReviews() {
      return { threads: [], note: "Reviews require remote Loomind API mode." };
    },
    async replyReview() {
      throw new Error("Replying to reviews requires remote Loomind API mode.");
    },
    async searchKnowledge(query, limit = 20) {
      const needle = query.trim().toLowerCase();
      const results = [];
      for (const f of readdirSync(baseDir).filter((name) => name.endsWith(".loomind.json"))) {
        const id = basename(f, ".loomind.json");
        if (!VALID_MAP_ID.test(id)) continue;
        try {
          const doc = loadDoc(id);
          const md = exportToMarkdown(doc);
          const title = richTextToPlainText(doc.sheets[0].rootTopic.title) || id;
          if (!needle || md.toLowerCase().includes(needle) || title.toLowerCase().includes(needle)) {
            results.push({ mapId: id, mapTitle: title, snippet: md.slice(0, 240) });
          }
          if (results.length >= limit) break;
        } catch {
          // Skip invalid files
        }
      }
      return { results };
    },
  };
}

export async function processJsonRpcLine(server, rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (error) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: error instanceof Error ? error.message : "Parse error" },
    };
  }
  if (!req || typeof req !== "object" || Array.isArray(req) || typeof req.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: req && typeof req === "object" && !Array.isArray(req) ? (req.id ?? null) : null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }
  try {
    return await server.handleRequest(req);
  } catch (error) {
    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code: -32603, message: error instanceof Error ? error.message : "Internal error" },
    };
  }
}

export function createSerializedLineHandler(server, writeLine) {
  let queue = Promise.resolve();
  return (line) => {
    queue = queue
      .then(async () => {
        const res = await processJsonRpcLine(server, line);
        if (res) writeLine(`${JSON.stringify(res)}\n`);
      })
      .catch((error) => {
        writeLine(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32603, message: error instanceof Error ? error.message : "Internal error" },
          })}\n`,
        );
      });
    return queue;
  };
}

async function main() {
  const deps = await loadMcpDependencies();
  const { createRemoteMcpBackend, LoomindMcpServer } = deps.mcpMod;

  const apiUrl = process.env.LOOMIND_API_URL?.trim();
  const apiToken = process.env.LOOMIND_API_TOKEN?.trim();
  const localDir = process.env.LOOMIND_LOCAL_DIR?.trim();

  const backend = apiUrl && apiToken
    ? createRemoteMcpBackend({ apiUrl, apiToken })
    : createLocalDirBackend(localDir || join(process.cwd(), ".loomind-maps"), deps);

  const server = new LoomindMcpServer(backend);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const handleLine = createSerializedLineHandler(server, (text) => process.stdout.write(text));

  let lastTask = Promise.resolve();
  rl.on("line", (line) => {
    lastTask = handleLine(line);
  });
  rl.on("close", () => {
    void lastTask;
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
