import {
  createRemoteMcpBackend,
  LoomindMcpServer,
  type McpJsonRpcRequest,
  type McpJsonRpcResponse,
} from "../../../packages/ai/src/mcp/server.js";
import { handleAgentApi } from "./agent-api.js";
import { authenticateApiToken } from "./api-tokens.js";
import { HttpError, json, readJson, securityHeaders } from "./http.js";
import { database } from "./permissions.js";

const MAX_MCP_REQUEST_BYTES = 1024 * 1024;
const MAX_MCP_BATCH_SIZE = 20;

function isJsonRpcRequest(value: unknown): value is McpJsonRpcRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.jsonrpc !== "2.0" || typeof rec.method !== "string" || !rec.method.trim()) return false;
  if (rec.id !== undefined && rec.id !== null && typeof rec.id !== "string" && typeof rec.id !== "number") {
    return false;
  }
  return true;
}

/**
 * Stateless Streamable HTTP MCP endpoint (`POST /api/mcp`).
 * Allows Claude Code, Cursor, GitHub Copilot, and custom MCP hosts to connect
 * directly with a Personal API Token (`Authorization: Bearer lm_pat_...`)
 * without cloning the repository or installing Node.js locally.
 */
export async function handleMcpHttp(
  request: Request,
  env: Env,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  if (request.method === "GET") {
    return json(
      { error: "Loomind MCP 使用无状态 HTTP POST JSON-RPC 传输。" },
      405,
      [],
      { Allow: "POST, DELETE" },
    );
  }
  if (request.method === "DELETE") {
    return new Response(null, {
      status: 204,
      headers: securityHeaders({ "Cache-Control": "no-store" }),
    });
  }
  if (request.method !== "POST") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST, DELETE" });
  }

  const token = await authenticateApiToken(request, env, ctx);
  if (!token) throw new HttpError(401, "API 密钥无效或已撤销。");

  const db = database(env);
  const ent = await db.prepare(
    "SELECT status, mcp_enabled AS mcpEnabled FROM account_entitlements WHERE user_sub = ?",
  ).bind(token.subject).first<{ status: string; mcpEnabled: number }>();
  if (ent && (ent.mcpEnabled === 0 || ent.status === "canceled" || ent.status === "past_due")) {
    throw new HttpError(403, "当前账户方案未启用 MCP / Agent API 访问权限。");
  }

  const authHeader = request.headers.get("Authorization") ?? "";
  const rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  const localeHeader = request.headers.get("X-Loomind-Locale");

  const localFetch: typeof fetch = async (input, init) => {
    const reqUrl = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    const parsedUrl = new URL(reqUrl);
    const headers = new Headers(init?.headers);
    if (localeHeader && !headers.has("X-Loomind-Locale")) {
      headers.set("X-Loomind-Locale", localeHeader);
    }
    const subReq = new Request(parsedUrl.toString(), {
      ...init,
      headers,
    });
    try {
      return await handleAgentApi(subReq, env, parsedUrl.pathname, ctx);
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.message }, err.status, [], err.headers);
      }
      throw err;
    }
  };

  const backend = createRemoteMcpBackend({
    apiUrl: env.AUTH_ORIGIN,
    apiToken: rawToken,
    fetchImpl: localFetch,
  });
  const server = new LoomindMcpServer(backend);

  const payload = await readJson(request, MAX_MCP_REQUEST_BYTES, "请求体过大。");

  if (Array.isArray(payload)) {
    if (payload.length === 0 || payload.length > MAX_MCP_BATCH_SIZE) {
      return json(
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC batch size." } },
        400,
      );
    }
    const responses: McpJsonRpcResponse[] = [];
    for (const item of payload) {
      if (!isJsonRpcRequest(item)) {
        responses.push({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        });
        continue;
      }
      const res = await server.handleRequest(item);
      if (res) responses.push(res);
    }
    if (responses.length === 0) {
      return new Response(null, {
        status: 202,
        headers: securityHeaders({ "Cache-Control": "no-store" }),
      });
    }
    return json(responses);
  }

  if (!isJsonRpcRequest(payload)) {
    return json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      400,
    );
  }

  const response = await server.handleRequest(payload);
  if (!response) {
    return new Response(null, {
      status: 202,
      headers: securityHeaders({ "Cache-Control": "no-store" }),
    });
  }
  return json(response);
}
