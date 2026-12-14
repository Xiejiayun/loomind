import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { createLocalDirBackend, localModes } from "./decisions.mjs";
import { createLocalServer } from "./server.mjs";
import { startReviewer } from "./web.mjs";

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

export async function run(deps, argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    dir: { type: "string" }, mode: { type: "string" }, "no-preview": { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("loomind-mcp [review|config] [--dir <local directory>] [--mode review|read-only|direct] [--no-preview]\nDefault: stdio MCP with reviewed local edits. Use config to print a local MCP client configuration. Run review separately in your own terminal for the private decision desk.");
    return;
  }
  if (positionals.length && (positionals.length !== 1 || !["review", "config"].includes(positionals[0]))) throw new Error("Unknown command. See --help.");
  const reviewer = positionals[0] === "review";
  const apiUrl = process.env.LOOMIND_API_URL?.trim();
  const apiToken = process.env.LOOMIND_API_TOKEN?.trim();
  const dir = values.dir ?? process.env.LOOMIND_LOCAL_DIR?.trim();
  const configuredMode = process.env.LOOMIND_MCP_MODE?.trim();
  const mode = values.mode ?? (configuredMode || "review");
  let server;
  if (values.dir !== undefined && !values.dir.trim()) throw new Error("Expected a non-empty --dir.");
  if (positionals[0] === "config") {
    if (!values.dir || !localModes.includes(mode)) throw new Error("Specify an explicit local --dir and valid mode for config.");
    const args = [resolve(process.argv[1]), "--dir", resolve(dir), "--mode", mode];
    if (values["no-preview"]) args.push("--no-preview");
    console.log(JSON.stringify({ mcpServers: { loomind: { command: process.execPath, args } } }, null, 2));
    return;
  }
  if (values.dir === undefined && (apiUrl || apiToken)) {
    if (!apiUrl || !apiToken) throw new Error("Configure both remote variables, or explicitly choose a local --dir.");
    if (reviewer || values.mode !== undefined || configuredMode) throw new Error("The review desk and local modes require a local --dir.");
    const { createRemoteMcpBackend, LoomindMcpServer } = deps.mcpMod;
    server = new LoomindMcpServer(createRemoteMcpBackend({ apiUrl, apiToken }));
  } else {
    const path = resolve(dir || ".loomind-maps");
    if (reviewer && mode !== "review") throw new Error("The human reviewer requires review mode.");
    const backend = createLocalDirBackend(path, deps, mode);
    if (reviewer) {
      const desk = await startReviewer(backend, deps);
      console.log(`Loomind · 本机决策审阅 / Private review desk\n${path}\n${desk.url}\n请在自己的浏览器打开。不要将此链接发给 Agent。Ctrl+C 退出。`);
      process.once("SIGINT", () => desk.close());
      process.once("SIGTERM", () => desk.close());
      return;
    }
    server = createLocalServer(backend, deps, { preview: !values["no-preview"] });
  }
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const handleLine = createSerializedLineHandler(server, (text) => process.stdout.write(text));
  try {
    for await (const line of input) await handleLine(line);
  } finally {
    server.close?.();
  }
}
