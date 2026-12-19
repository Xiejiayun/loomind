import { gunzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium, test as base, webkit, type Browser, type BrowserContext, type Page, type PlaywrightWorkerOptions, type Request as PwRequest } from "@playwright/test";

export function parseRequestJson(request: PwRequest): unknown {
  const buf = request.postDataBuffer();
  if (!buf) return null;
  const raw = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
  return JSON.parse(raw.toString("utf8"));
}
import { SignJWT } from "jose";
import { createTestHarness } from "wrangler";

export const cloudBrowser = { locale: "en-US", ignoreHTTPSErrors: true };

export async function withPeerBrowser(
  browserName: PlaywrightWorkerOptions["browserName"],
  use: (peer: Browser) => Promise<void>,
) {
  const peer = await (browserName === "chromium" ? webkit : chromium).launch();
  try {
    await use(peer);
  } finally {
    try {
      await Promise.all(peer.contexts().map((context) => context.close()));
    } finally {
      await peer.close();
    }
  }
}

interface CloudWorker {
  origin: string;
  openPage(context: BrowserContext, subject?: string): Promise<Page>;
  pruneUpdates(mapId: string): Promise<number>;
}

interface CloudServer {
  url: URL;
  secret: string;
  db: D1Database;
}

// Ordered child-before-parent so foreign keys without ON DELETE CASCADE stay valid.
const CLOUD_TABLES = [
  "workspace_activity",
  "ai_search_cache",
  "mindmap_topic_embeddings",
  "idempotency_keys",
  "mindmap_review_mentions",
  "content_blob_refs",
  "content_blobs",
  "content_r2_cleanup",
  "mindmap_review_reads",
  "mindmap_cross_links",
  "mindmap_topic_index",
  "api_tokens",
  "billing_webhook_events",
  "account_entitlements",
  "workspace_template_blocks",
  "workspace_templates",
  "mindmap_live_parts",
  "mindmap_review_replies",
  "mindmap_review_threads",
  "mindmap_document_blocks",
  "workspace_sidebar_orders",
  "mindmap_ai_messages",
  "mindmap_presence",
  "mindmap_crdt_updates",
  "mindmap_revisions",
  "direct_invites",
  "share_invites",
  "mindmap_members",
  "workspace_members",
  "mindmaps",
  "workspaces",
  "ai_usage_daily",
] as const;

async function assertAllTablesCovered(db: D1Database) {
  const { results } = await db
    .prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        AND name NOT LIKE '_cf_%'
        AND name != 'd1_migrations'
        AND name NOT LIKE 'mindmap_topic_fts%'
    `)
    .all<{ name: string }>();
  const covered = new Set<string>(CLOUD_TABLES);
  const missing = results.map((row) => row.name).filter((name) => !covered.has(name));
  if (missing.length > 0) {
    throw new Error(`Update cloud-worker.ts CLOUD_TABLES to include newly migrated D1 table(s): ${missing.join(", ")}`);
  }
}

async function resetCloudDatabase(db: D1Database) {
  const { results } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all<{ name: string }>();
  const existing = new Set(results.map((row) => row.name));
  const toClear = CLOUD_TABLES.filter((table) => existing.has(table));
  if (toClear.length > 0) {
    await db.batch(toClear.map((table) => db.prepare(`DELETE FROM "${table}"`)));
  }
}

export function cloudPages(url: URL, secret: string): Pick<CloudWorker, "origin" | "openPage"> {
  return { origin: url.origin, async openPage(context, subject) {
    if (subject) {
      const name = "__Host-loomind-session";
      const value = await new SignJWT({ email: `${subject}@example.test` }).setProtectedHeader({ alg: "HS256" })
        .setIssuer(url.origin).setAudience(name).setSubject(subject).setIssuedAt().setExpirationTime("10m").sign(new TextEncoder().encode(secret));
      await context.addCookies([{ name, value, domain: url.hostname, path: "/", secure: true, httpOnly: true, sameSite: "Strict" }]);
    }
    await context.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ contentType: "text/css", body: "" }));
    const page = await context.newPage();
    if (context.browser()?.browserType().name() === "chromium") {
      await page.route(`${url.origin}/assets/*.css`, async (route) => {
        const response = await route.fetch({ maxRedirects: 0 });
        try {
          await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      });
    }
    return page;
  } };
}

export const test = base.extend<{ cloud: CloudWorker }, { cloudServer: CloudServer }>({
  cloudServer: [async ({}, use) => {
    const secret = randomBytes(32).toString("hex");
    const configPath = fileURLToPath(new URL("./wrangler.jsonc", import.meta.url));
    const worker = { configPath, secrets: { SESSION_SECRET: secret } };
    const server = createTestHarness({ workers: [worker] });
    try {
      const { url } = await server.listen();
      await server.update({ workers: [{ ...worker, vars: { AUTH_ORIGIN: url.origin } }] });
      await server.getWorker().applyD1Migrations("DB");
      const { DB: db } = await server.getWorker<{ DB: D1Database }>().getEnv();
      await assertAllTablesCovered(db);
      await use({ url, secret, db });
    } finally { await server.close(); }
  }, { scope: "worker" }],

  cloud: async ({ cloudServer }, use) => {
    await resetCloudDatabase(cloudServer.db);
    try {
      await use({ ...cloudPages(cloudServer.url, cloudServer.secret), async pruneUpdates(mapId) {
        const result = await cloudServer.db.prepare("DELETE FROM mindmap_crdt_updates WHERE mindmap_id = ?").bind(mapId).run();
        return result.meta.changes;
      } });
    } finally { await resetCloudDatabase(cloudServer.db); }
  },
});
