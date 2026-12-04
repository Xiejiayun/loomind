#!/usr/bin/env node
/**
 * Stdio JSON-RPC 2.0 MCP Server entrypoint for Claude Code, GitHub Copilot, and Cursor.
 * Usage:
 *   LOOMIND_API_URL=https://loomind.jeremyxie.com LOOMIND_API_TOKEN=lm_pat_... node scripts/loomind-mcp.mjs
 * Or local file mode (no server required):
 *   LOOMIND_LOCAL_DIR=./my-maps node scripts/loomind-mcp.mjs
 */
import { createInterface } from "node:readline";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { createRemoteMcpBackend, LoomindMcpServer } from "@loomind/ai/mcp";
import {
  createDocument,
  createSheet,
  createTopic,
  exportToMarkdown,
  importFromMarkdown,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  richTextToPlainText,
} from "@loomind/core";
import { applyAiCommandsDetailed, AiSafeCommandSchema, serializeAiContext } from "@loomind/ai";

function createLocalDirBackend(dir) {
  mkdirSync(dir, { recursive: true });
  const fileFor = (id) => join(dir, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.loomind.json`);
  const loadDoc = (id) => MindmapDocumentSchema.parse(JSON.parse(readFileSync(fileFor(id), "utf8")));

  return {
    async listMaps() {
      return readdirSync(dir)
        .filter((f) => f.endsWith(".loomind.json"))
        .map((f) => {
          const id = basename(f, ".loomind.json");
          try {
            const doc = loadDoc(id);
            return { id, title: richTextToPlainText(doc.sheets[0].rootTopic.title) || id, revision: 1 };
          } catch {
            return { id, title: id, revision: 1 };
          }
        });
    },
    async readMap(mapId) {
      const doc = loadDoc(mapId);
      const title = richTextToPlainText(doc.sheets[0].rootTopic.title) || mapId;
      return { id: mapId, title, revision: 1, document: doc, outline: serializeAiContext(doc, doc.activeSheetId, null) };
    },
    async createMap(input) {
      const id = crypto.randomUUID();
      const doc = input.outlineMarkdown?.trim()
        ? importFromMarkdown(input.outlineMarkdown)
        : createDocument([createSheet("sheet-1", input.title, createTopic("root", input.title))]);
      if (input.structure) doc.sheets[0].structure = input.structure;
      writeFileSync(fileFor(id), JSON.stringify(doc, null, 2), "utf8");
      return { id, title: input.title, revision: 1 };
    },
    async applyCommands(mapId, ops) {
      const doc = loadDoc(mapId);
      const parsedOps = ops.map((op) => AiSafeCommandSchema.parse(op));
      const adapter = new LocalImmerSyncAdapter(doc);
      const report = applyAiCommandsDetailed(adapter, doc.activeSheetId, parsedOps, `mcp-local:${Date.now()}`, "en");
      const next = adapter.getDocument();
      writeFileSync(fileFor(mapId), JSON.stringify(next, null, 2), "utf8");
      return { revision: 2, appliedCount: report.appliedCount, summary: `Applied ${report.appliedCount} ops locally.` };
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
      for (const f of readdirSync(dir).filter((name) => name.endsWith(".loomind.json"))) {
        const id = basename(f, ".loomind.json");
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

const apiUrl = process.env.LOOMIND_API_URL?.trim();
const apiToken = process.env.LOOMIND_API_TOKEN?.trim();
const localDir = process.env.LOOMIND_LOCAL_DIR?.trim();

const backend = apiUrl && apiToken
  ? createRemoteMcpBackend({ apiUrl, apiToken })
  : createLocalDirBackend(localDir || join(process.cwd(), ".loomind-maps"));

const server = new LoomindMcpServer(backend);
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  void (async () => {
    try {
      const req = JSON.parse(trimmed);
      const res = await server.handleRequest(req);
      if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
    } catch (error) {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: error instanceof Error ? error.message : "Parse error" } })}\n`,
      );
    }
  })();
});
