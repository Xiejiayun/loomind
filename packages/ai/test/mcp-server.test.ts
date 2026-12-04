import { describe, expect, it } from "vitest";
import { createMemoryMcpBackend, LoomindMcpServer, LOOMIND_MCP_TOOLS } from "../src/mcp/server.js";

describe("Phase 2 MCP Server: JSON-RPC 2.0 Agent-to-Canvas protocol", () => {
  it("handles initialize, tools/list, map creation, command mutation, knowledge search, and resource reads", async () => {
    const backend = createMemoryMcpBackend();
    const server = new LoomindMcpServer(backend);

    const init = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(init?.result).toMatchObject({ protocolVersion: "2024-11-05", serverInfo: { name: "loomind-mcp" } });

    const tools = await server.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((tools?.result as { tools: unknown[] }).tools).toHaveLength(LOOMIND_MCP_TOOLS.length);

    // Create a map via MCP tool
    const createdRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "loomind_create_map",
        arguments: {
          title: "Distributed Cache",
          outlineMarkdown: "# Distributed Cache\n- Replication\n- Eviction",
          structure: "brace",
        },
      },
    });
    const created = JSON.parse((createdRes?.result as { content: Array<{ text: string }> }).content[0].text) as { id: string; revision: number };
    expect(created.revision).toBe(1);

    // Read outline via MCP resource
    const resourceRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "resources/read",
      params: { uri: `loomind://maps/${created.id}` },
    });
    const outline = JSON.parse((resourceRes?.result as { contents: Array<{ text: string }> }).contents[0].text) as {
      outline: { id: string; title: string };
    };
    expect(outline.outline.title).toBe("Distributed Cache");

    // Mutate map incrementally via loomind_apply_commands
    const applyRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "loomind_apply_commands",
        arguments: {
          mapId: created.id,
          ops: [
            {
              kind: "addChildren",
              targetTopicId: outline.outline.id,
              items: [{ title: "Consistency Guarantees", labels: ["Architecture"], origin: "ai" }],
            },
          ],
        },
      },
    });
    const applied = JSON.parse((applyRes?.result as { content: Array<{ text: string }> }).content[0].text) as {
      revision: number;
      appliedCount: number;
    };
    expect(applied.revision).toBe(2);
    expect(applied.appliedCount).toBe(1);

    // Full-text knowledge search across maps
    const searchRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "loomind_search_knowledge", arguments: { query: "Consistency" } },
    });
    const search = JSON.parse((searchRes?.result as { content: Array<{ text: string }> }).content[0].text) as {
      results: Array<{ mapId: string }>;
    };
    expect(search.results.some((r) => r.mapId === created.id)).toBe(true);
  });
});
