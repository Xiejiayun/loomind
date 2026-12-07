import {
  createDocument,
  createSheet,
  createTopic,
  exportToMarkdown,
  importFromMarkdown,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  MindmapStructureSchema,
  richTextToPlainText,
  type MindmapDocument,
  type MindmapStructure,
} from "@loomind/core";
import { applyAiCommandsDetailed } from "../actions.js";
import { AiSafeCommandSchema, serializeAiContext, type AiSafeCommand } from "../protocol.js";

export interface McpJsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface LoomindMcpBackend {
  listMaps(): Promise<Array<{ id: string; title: string; revision: number; updatedAt?: string }>>;
  readMap(mapId: string): Promise<{ id: string; title: string; revision: number; document: MindmapDocument; outline: unknown }>;
  createMap(input: { title: string; outlineMarkdown?: string; structure?: MindmapStructure }): Promise<{ id: string; title: string; revision: number; url?: string }>;
  applyCommands(mapId: string, ops: AiSafeCommand[]): Promise<{ revision: number; appliedCount: number; summary: string }>;
  readReviews(mapId: string): Promise<unknown>;
  replyReview(mapId: string, threadId: number, body: string): Promise<unknown>;
  searchKnowledge(query: string, limit?: number): Promise<unknown>;
}

export interface RemoteMcpOptions {
  apiUrl: string;
  apiToken: string;
  fetchImpl?: typeof fetch;
  /** Default request timeout in milliseconds (default: 30_000) */
  timeoutMs?: number;
  /** Maximum response payload bytes to read (default: 8 MiB) */
  maxResponseBytes?: number;
}

const DEFAULT_REMOTE_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

function assertValidThreadId(threadId: number): number {
  if (!Number.isSafeInteger(threadId) || threadId <= 0) {
    throw new Error(`Invalid review threadId: ${String(threadId)}`);
  }
  return threadId;
}

function stripInlineAssetsFromDocument(doc: MindmapDocument): MindmapDocument {
  if (!doc.assets || Object.keys(doc.assets).length === 0) return doc;
  const redactedAssets: MindmapDocument["assets"] = {};
  for (const [key, asset] of Object.entries(doc.assets)) {
    redactedAssets[key] = {
      ...asset,
      // Omit multi-MB inline base64 payloads from MCP tool output to protect LLM context windows
      dataBase64: "",
    };
  }
  return { ...doc, assets: redactedAssets };
}

export function createRemoteMcpBackend(opts: RemoteMcpOptions): LoomindMcpBackend {
  const base = opts.apiUrl.replace(/\/+$/, "");
  const fetcher = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
  const maxResponseBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetcher(`${base}${path}`, {
        ...init,
        signal: init?.signal ?? controller.signal,
        headers: {
          Authorization: `Bearer ${opts.apiToken}`,
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
          ...init?.headers,
        },
      });
      const contentLenHeader = Number(res.headers.get("Content-Length"));
      if (Number.isFinite(contentLenHeader) && contentLenHeader > maxResponseBytes) {
        throw new Error(`Loomind API response exceeded max size (${maxResponseBytes} bytes)`);
      }
      const text = await res.text();
      if (new TextEncoder().encode(text).byteLength > maxResponseBytes) {
        throw new Error(`Loomind API response exceeded max size (${maxResponseBytes} bytes)`);
      }
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { error: text };
      }
      if (!res.ok) {
        const msg = parsed && typeof parsed === "object" && typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : `Loomind API HTTP ${res.status}`;
        throw new Error(msg);
      }
      return parsed as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    listMaps: () => call("/api/v1/maps"),
    readMap: (mapId) => call(`/api/v1/maps/${encodeURIComponent(mapId)}`),
    createMap: (input) => call("/api/v1/maps", { method: "POST", body: JSON.stringify(input) }),
    applyCommands: (mapId, ops) =>
      call(`/api/v1/maps/${encodeURIComponent(mapId)}/commands`, { method: "POST", body: JSON.stringify({ ops }) }),
    readReviews: (mapId) => call(`/api/v1/maps/${encodeURIComponent(mapId)}/reviews`),
    replyReview: async (mapId, threadId, body) => {
      const safeThreadId = assertValidThreadId(threadId);
      return call(`/api/v1/maps/${encodeURIComponent(mapId)}/reviews/${safeThreadId}/reply`, {
        method: "POST",
        body: JSON.stringify({ body }),
      });
    },
    searchKnowledge: (query, limit = 20) =>
      call(`/api/v1/knowledge/search?q=${encodeURIComponent(query)}&limit=${encodeURIComponent(String(limit))}`),
  };
}

export interface MemoryMapRecord {
  id: string;
  title: string;
  revision: number;
  updatedAt: string;
  document: MindmapDocument;
  reviews: Array<{ id: number; topicId: string; body: string; author: string; replies: Array<{ body: string; author: string }> }>;
}

export function createMemoryMcpBackend(initialMaps: MemoryMapRecord[] = []): LoomindMcpBackend {
  const store = new Map(initialMaps.map((m) => [m.id, m]));

  return {
    async listMaps() {
      return Array.from(store.values()).map(({ id, title, revision, updatedAt }) => ({ id, title, revision, updatedAt }));
    },
    async readMap(mapId) {
      const rec = store.get(mapId);
      if (!rec) throw new Error(`Mind map "${mapId}" not found.`);
      const outline = serializeAiContext(rec.document, rec.document.activeSheetId, null);
      return { id: rec.id, title: rec.title, revision: rec.revision, document: rec.document, outline };
    },
    async createMap(input) {
      const id = crypto.randomUUID();
      const doc = input.outlineMarkdown?.trim()
        ? importFromMarkdown(input.outlineMarkdown)
        : createDocument([createSheet("sheet-1", input.title, createTopic("root", input.title))]);
      if (input.structure !== undefined) {
        const parsedStructure = MindmapStructureSchema.safeParse(input.structure);
        if (!parsedStructure.success) {
          throw new Error(`Invalid mindmap structure: "${String(input.structure)}".`);
        }
        doc.sheets[0].structure = parsedStructure.data;
      }
      const title = input.title.trim() || richTextToPlainText(doc.sheets[0].rootTopic.title) || "Untitled";
      doc.sheets[0].title = title;
      MindmapDocumentSchema.parse(doc);
      const rec: MemoryMapRecord = { id, title, revision: 1, updatedAt: new Date().toISOString(), document: doc, reviews: [] };
      store.set(id, rec);
      return { id, title, revision: 1 };
    },
    async applyCommands(mapId, ops) {
      const rec = store.get(mapId);
      if (!rec) throw new Error(`Mind map "${mapId}" not found.`);
      const parsedOps = ops.map((op) => AiSafeCommandSchema.parse(op));
      const adapter = new LocalImmerSyncAdapter(rec.document);
      const report = applyAiCommandsDetailed(adapter, rec.document.activeSheetId, parsedOps, `mcp:${Date.now()}`, "en");
      const nextDoc = adapter.getDocument();
      MindmapDocumentSchema.parse(nextDoc);
      rec.document = nextDoc;
      rec.revision += 1;
      rec.updatedAt = new Date().toISOString();
      return {
        revision: rec.revision,
        appliedCount: report.appliedCount,
        summary: `Applied ${report.appliedCount} ops (+${report.addedNodes} added, ${report.updatedNodes} updated).`,
      };
    },
    async readReviews(mapId) {
      const rec = store.get(mapId);
      if (!rec) throw new Error(`Mind map "${mapId}" not found.`);
      return { threads: rec.reviews };
    },
    async replyReview(mapId, threadId, body) {
      const rec = store.get(mapId);
      const thread = rec?.reviews.find((r) => r.id === threadId);
      if (!thread) throw new Error(`Review thread #${threadId} not found.`);
      thread.replies.push({ body, author: "mcp-agent" });
      return { ok: true, threadId };
    },
    async searchKnowledge(query, limit = 20) {
      const needle = query.trim().toLowerCase();
      const hits: Array<{ mapId: string; mapTitle: string; snippet: string }> = [];
      for (const rec of store.values()) {
        const md = exportToMarkdown(rec.document);
        if (!needle || md.toLowerCase().includes(needle) || rec.title.toLowerCase().includes(needle)) {
          hits.push({ mapId: rec.id, mapTitle: rec.title, snippet: md.slice(0, 240) });
        }
        if (hits.length >= limit) break;
      }
      return { results: hits };
    },
  };
}

export const LOOMIND_MCP_TOOLS = [
  {
    name: "loomind_list_maps",
    description: "List all accessible Loomind mind maps with their IDs, titles, and revision numbers.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "loomind_read_map",
    description: "Read a Loomind mind map's structured outline, stable topic IDs, notes, and source citations (omits raw inline base64 assets by default).",
    inputSchema: {
      type: "object",
      properties: {
        mapId: { type: "string", description: "Target mind map UUID." },
        includeDocument: { type: "boolean", description: "Optional: include document JSON (with inline base64 asset data stripped)." },
      },
      required: ["mapId"],
    },
  },
  {
    name: "loomind_create_map",
    description: "Create a new Loomind mind map from a title and optional Markdown outline or layout structure.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Central topic and map title." },
        outlineMarkdown: { type: "string", description: "Optional Markdown bullet/heading outline to build branches." },
        structure: {
          type: "string",
          enum: ["mindmap", "logic", "org", "brace", "indented", "timeline", "fishbone", "treeTable", "matrix"],
        },
      },
      required: ["title"],
    },
  },
  {
    name: "loomind_apply_commands",
    description: "Apply structured incremental edits (addChildren, setTitle, setNote, setSummary, setBoundary, setProvenance, setStyle) to an existing Loomind mind map.",
    inputSchema: {
      type: "object",
      properties: {
        mapId: { type: "string" },
        ops: { type: "array", items: { type: "object" }, description: "Array of Loomind AiSafeCommand operations." },
      },
      required: ["mapId", "ops"],
    },
  },
  {
    name: "loomind_read_reviews",
    description: "Read human NodeReview discussion threads and comments attached to a mind map for Human-in-the-Loop collaboration.",
    inputSchema: {
      type: "object",
      properties: { mapId: { type: "string" } },
      required: ["mapId"],
    },
  },
  {
    name: "loomind_reply_review",
    description: "Post an agent reply to an open NodeReview thread on a mind map.",
    inputSchema: {
      type: "object",
      properties: {
        mapId: { type: "string" },
        threadId: { type: "number" },
        body: { type: "string" },
      },
      required: ["mapId", "threadId", "body"],
    },
  },
  {
    name: "loomind_search_knowledge",
    description: "Full-text search across all accessible Loomind mind maps (node titles, notes, labels, and citations).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
  },
] as const;

export class LoomindMcpServer {
  constructor(private readonly backend: LoomindMcpBackend) {}

  async handleRequest(req: McpJsonRpcRequest): Promise<McpJsonRpcResponse | null> {
    // JSON-RPC 2.0 §4.1: requests without an `id` member are Notifications and MUST NOT receive a response.
    if (req.id === undefined) return null;
    const id = req.id;

    try {
      switch (req.method) {
        case "initialize":
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2024-11-05",
              serverInfo: { name: "loomind-mcp", version: "0.1.0" },
              capabilities: { tools: {}, resources: {} },
            },
          };
        case "ping":
          return { jsonrpc: "2.0", id, result: {} };
        case "tools/list":
          return { jsonrpc: "2.0", id, result: { tools: LOOMIND_MCP_TOOLS } };
        case "resources/list": {
          const maps = await this.backend.listMaps();
          return {
            jsonrpc: "2.0",
            id,
            result: {
              resources: maps.map((m) => ({
                uri: `loomind://maps/${m.id}`,
                name: m.title,
                mimeType: "application/json",
              })),
            },
          };
        }
        case "resources/read": {
          const uri = typeof req.params?.uri === "string" ? req.params.uri : "";
          const match = /^loomind:\/\/maps\/([^/]+)$/.exec(uri);
          if (!match) throw new Error(`Unsupported resource URI: ${uri}`);
          const data = await this.backend.readMap(match[1]);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [{ uri, mimeType: "application/json", text: JSON.stringify(data.outline, null, 2) }],
            },
          };
        }
        case "tools/call": {
          const name = typeof req.params?.name === "string" ? req.params.name : "";
          const args = (req.params?.arguments && typeof req.params.arguments === "object"
            ? req.params.arguments
            : {}) as Record<string, unknown>;
          const output = await this.callTool(name, args);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
            },
          };
        }
        default:
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
      };
    }
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "loomind_list_maps":
        return this.backend.listMaps();
      case "loomind_read_map": {
        const data = await this.backend.readMap(String(args.mapId ?? ""));
        const assetCount = data.document?.assets ? Object.keys(data.document.assets).length : 0;
        if (args.includeDocument === true && data.document) {
          return {
            id: data.id,
            title: data.title,
            revision: data.revision,
            outline: data.outline,
            assetCount,
            document: stripInlineAssetsFromDocument(data.document),
          };
        }
        return {
          id: data.id,
          title: data.title,
          revision: data.revision,
          outline: data.outline,
          assetCount,
        };
      }
      case "loomind_create_map": {
        let structure: MindmapStructure | undefined;
        if (args.structure !== undefined) {
          const parsed = MindmapStructureSchema.safeParse(args.structure);
          if (!parsed.success) {
            throw new Error(`Invalid mindmap structure: "${String(args.structure)}".`);
          }
          structure = parsed.data;
        }
        return this.backend.createMap({
          title: String(args.title ?? "Untitled Mind Map"),
          outlineMarkdown: typeof args.outlineMarkdown === "string" ? args.outlineMarkdown : undefined,
          structure,
        });
      }
      case "loomind_apply_commands":
        return this.backend.applyCommands(
          String(args.mapId ?? ""),
          Array.isArray(args.ops) ? (args.ops as AiSafeCommand[]) : [],
        );
      case "loomind_read_reviews":
        return this.backend.readReviews(String(args.mapId ?? ""));
      case "loomind_reply_review": {
        const threadId = assertValidThreadId(Number(args.threadId));
        return this.backend.replyReview(
          String(args.mapId ?? ""),
          threadId,
          String(args.body ?? ""),
        );
      }
      case "loomind_search_knowledge":
        return this.backend.searchKnowledge(
          String(args.query ?? ""),
          typeof args.limit === "number" ? args.limit : 20,
        );
      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }
}
