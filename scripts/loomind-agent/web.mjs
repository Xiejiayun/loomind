import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { renderPage } from "./view.mjs";
import { reviewSummary } from "./decisions.mjs";

const nonce = () => randomBytes(32).toString("hex");
const lifetime = 15 * 60_000;

function reply(response, status, data, type = "application/json") {
  response.writeHead(status, { "Content-Type": `${type}${type === "application/zip" ? "" : "; charset=utf-8"}` });
  response.end(type === "application/json" ? JSON.stringify(data) : data);
}

async function listen(handler) {
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const host = `127.0.0.1:${request.socket.localPort}`;
    if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== `http://${host}`)) {
      return reply(response, 403, { error: "Use the local review address." });
    }
    try {
      await handler(request, response);
    } catch (error) {
      reply(response, 400, { error: error.message });
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => { server.close(); server.closeAllConnections(); } };
}

export function createPreview() {
  const links = new Map();
  let server;
  return {
    async add(view) {
      server ??= await listen((request, response) => {
        const entry = links.get(request.url);
        if (request.method !== "GET" || !entry || entry.expires <= Date.now()) return reply(response, 404, { error: "Preview expired. Call loomind_show_map again." });
        reply(response, 200, renderPage("preview", entry.view), "text/html");
      });
      const path = `/preview/${nonce()}`;
      links.set(path, { view, expires: Date.now() + lifetime });
      if (links.size > 8) links.delete(links.keys().next().value);
      return server.origin + path;
    },
    close() { server?.close(); links.clear(); },
  };
}

async function readBody(request) {
  let text = "";
  request.setEncoding("utf8");
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 32_768) throw new Error("Review request too large.");
  }
  return JSON.parse(text);
}

export async function startReviewer(backend, deps) {
  const { store } = backend;
  const key = nonce();
  const plans = new Map();
  const server = await listen(async (request, response) => {
    if (request.method === "GET" && request.url === "/") return reply(response, 200, renderPage("review"), "text/html");
    if (request.url !== "/api" || request.method !== "POST" || request.headers.authorization !== `Bearer ${key}` ||
      request.headers.origin !== server.origin || request.headers["content-type"] !== "application/json") {
      return reply(response, 403, { error: "请使用本机终端显示的审阅链接。" });
    }
    const { action, mapId, sheetId, reviewId, selected, confirmation, version, topicId } = await readBody(request);
    const ok = (value) => reply(response, 200, value);
    switch (action) {
      case "list": return ok({ maps: store.list(), queue: store.queue(), pitch: Boolean(deps.pitch) });
      case "view": {
        const { view, plan } = backend.preview(mapId, sheetId, reviewId, selected);
        if (plan) {
          view.confirmation = nonce();
          plans.set(view.confirmation, { mapId, reviewId, version: view.version, plan, expires: Date.now() + lifetime });
          if (plans.size > 8) plans.delete(plans.keys().next().value);
        }
        return ok(view);
      }
      case "accept": {
        const ticket = plans.get(confirmation);
        if (!ticket || ticket.expires <= Date.now() || ticket.mapId !== mapId || ticket.reviewId !== reviewId || ticket.version !== version) {
          throw new Error("预览已过期，请刷新并重新核对选择。");
        }
        plans.delete(confirmation);
        if (ticket.plan.prepared) store.finish(reviewId, ticket.plan.prepared);
        else store.commit(mapId, version, ticket.plan.after, "review", reviewId, ticket.plan.selected);
        return ok(reviewSummary(store.review(reviewId)));
      }
      case "reject": {
        if (store.review(reviewId).mapId !== mapId) throw new Error("Review belongs to another map.");
        return ok(reviewSummary(store.reject(reviewId)));
      }
      case "evidence": return ok(backend.markReviewed(mapId, version, sheetId, topicId));
      case "restore": return ok(backend.restore(mapId, version));
      case "download": {
        const map = store.requireCurrent(mapId, version);
        const snapshot = deps.coreMod.createDeliverableSnapshot(map.document, { sheetId, mapId });
        const memo = deps.coreMod.compileDeliverableSnapshotToBrief(snapshot, "decision-memo", "zh");
        const { fingerprint, generatedAt, evidence } = snapshot;
        const files = { "decision-memo.md": Buffer.from(memo), "decision.loomind.json": Buffer.from(map.raw) };
        const report = { mapId, sheetId, version, fingerprint, generatedAt, evidence };
        if (deps.pitch) {
          const { bytes, delivery } = await deps.pitch(snapshot);
          files["decision.pptx"] = bytes;
          report.pitch = delivery;
        }
        files["evidence.json"] = Buffer.from(JSON.stringify(report, null, 2));
        return reply(response, 200, deps.zipSync(files), "application/zip");
      }
      default: throw new Error("Unknown review action.");
    }
  });
  return { url: `${server.origin}/#${key}`, close() { server.close(); plans.clear(); store.close(); } };
}
