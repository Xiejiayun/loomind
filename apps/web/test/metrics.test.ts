import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../worker/auth.js";
import { metricRoute, RequestMetrics } from "../worker/metrics.js";
import { captureMetrics } from "./fixtures/metrics.js";

beforeEach(() => vi.spyOn(Math, "random").mockReturnValue(0));
afterEach(() => vi.restoreAllMocks());

describe("explicit Analytics Engine metrics", () => {
  it.each([
    ["/api/auth/session", "/api/auth/session"],
    ["/api/ai/config", "/api/ai/config"],
    ["/api/ai/stream", "/api/ai/stream"],
    ["/api/tokens", "/api/tokens"],
    ["/api/tokens/token-uuid-123", "/api/tokens/:id"],
    ["/api/account", "/api/account"],
    ["/api/account/entitlements", "/api/account/entitlements"],
    ["/api/billing/checkout", "/api/billing/checkout"],
    ["/api/billing/portal", "/api/billing/portal"],
    ["/api/webhooks/stripe", "/api/webhooks/stripe"],
    ["/api/mcp", "/api/mcp"],
    ["/api/knowledge/search", "/api/knowledge/search"],
    ["/api/v1/knowledge/search", "/api/v1/knowledge/search"],
    ["/api/v1/maps", "/api/v1/maps"],
    ["/api/v1/maps/private-map-id", "/api/v1/maps/:id"],
    ["/api/v1/maps/private-map-id/commands", "/api/v1/maps/:id/commands"],
    ["/api/v1/maps/private-map-id/reviews", "/api/v1/maps/:id/reviews"],
    ["/api/v1/maps/private-map-id/reviews/42/reply", "/api/v1/maps/:id/reviews/:threadId/reply"],
    ["/api/invites/preview", "/api/invites/preview"],
    ["/api/invites/accept", "/api/invites/accept"],
    ["/api/invites/inbox", "/api/invites/inbox"],
    ["/api/invites/inbox/invite-id/accept", "/api/invites/inbox/:id/accept"],
    ["/api/invites/inbox/invite-id/decline", "/api/invites/inbox/:id/decline"],
    ["/api/invites/credential", "/api/invites/:token"],
    ["/api/invites/credential/accept", "/api/invites/:token/accept"],
    ["/api/shares/members", "/api/shares/members"],
    ["/api/shares/direct", "/api/shares/direct"],
    ["/api/shares/direct/invite-id", "/api/shares/direct/:id"],
    ["/api/public-maps/private-id", "/api/public-maps/:id"],
    ["/api/public-maps/private-id/copy", "/api/public-maps/:id/copy"],
    ["/api/mindmaps/private-id/public-link/preview", "/api/mindmaps/:id/public-link/preview"],
    ["/api/workspaces/private-id", "/api/workspaces/:id"],
    ["/api/workspaces/private-id/leave", "/api/workspaces/:id/leave"],
    ["/api/workspaces/private-id/templates/template-id/copies", "/api/workspaces/:id/templates/:id/copies"],
    ["/api/mindmaps/private-id/backlinks", "/api/mindmaps/:id/backlinks"],
    ["/api/mindmaps/private-id/revisions/12", "/api/mindmaps/:id/revisions/:revision"],
    ["/api/mindmaps/private-id/revisions/12/milestone", "/api/mindmaps/:id/revisions/:revision/milestone"],
    ["/api/mindmaps/private-id/comments/read", "/api/mindmaps/:id/comments/read"],
    ["/api/mindmaps/private-id/comments/comment-id", "/api/mindmaps/:id/comments/:id"],
    ["/api/mindmaps/trash", "/api/mindmaps/trash"],
    ["/api/workspace/bootstrap", "/api/workspace/bootstrap"],
    ["/api/mindmaps/private-id/restore", "/api/mindmaps/:id/restore"],
    ["/api/notifications", "/api/notifications"],
    ["/api/notifications/read", "/api/notifications/read"],
    ["/api/assets/proxy", "/api/assets/proxy"],
    ["/api/mindmaps/private-id/duplicate", "/api/mindmaps/:id/duplicate"],
    ["/api/mindmaps/private-id/members", "/api/mindmaps/:id/members"],
    ["/api/mindmaps/private-id/activity", "/api/mindmaps/:id/activity"],
    ["/api/mindmaps/private-id/comments/42/replies/7", "/api/mindmaps/:id/comments/:threadId/replies/:replyId"],
    ["/api/workspaces/private-id/members", "/api/workspaces/:id/members"],
    ["/api/workspaces/private-id/activity", "/api/workspaces/:id/activity"],
    ["/api/workspaces/private-id/transfer-ownership", "/api/workspaces/:id/transfer-ownership"],
    ["/api/unknown/credential", "unmatched"],
  ])("normalizes %s to a fixed route template", (path, expected) => expect(metricRoute(path)).toBe(expected));

  it("writes only ordered fields without credentials, content, arbitrary methods or incoming request IDs", async () => {
    const captured = captureMetrics();
    const secret = "sensitive-value@example.test";
    const request = new Request(`https://loomind.test/api/invites/${secret}?token=${secret}`, {
      method: "SECRET_METHOD", headers: { Authorization: `Bearer ${secret}`, Cookie: secret, "X-Request-Id": secret }, body: secret,
    });
    const metrics = new RequestMetrics(request, captured.dataset);
    metrics.document(1234); metrics.version(8);
    const response = metrics.respond(new Response("private response", { status: 403 }));
    expect(await response.text()).toBe("private response");
    expect(response.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(captured.points).toHaveLength(1);
    const raw = JSON.stringify(captured.points);
    expect(raw).not.toContain(secret); expect(raw).not.toContain("SECRET_METHOD"); expect(raw).not.toContain("private response");
    expect(captured.points[0]).toEqual({
      indexes: ["api_request:/api/invites/:token:rejected"],
      blobs: ["1", "api_request", "/api/invites/:token", "OTHER", "rejected", metrics.requestId, "", ""],
      doubles: [expect.any(Number), 403, 1234, 8, -1, -1, 10],
    });
  });

  it("preserves multiple cookies and stream cancellation without reading or cloning the body", async () => {
    const captured = captureMetrics();
    const metrics = new RequestMetrics(new Request("https://loomind.test/api/auth/google"), captured.dataset);
    const headers = new Headers(); headers.append("Set-Cookie", "one=1; Secure"); headers.append("Set-Cookie", "two=2; Secure");
    const cancel = vi.fn();
    const original = new Response(new ReadableStream({ cancel }), { headers });
    const response = metrics.respond(original);
    expect(response.body).toBe(original.body);
    expect(response.headers.getSetCookie()).toEqual(["one=1; Secure", "two=2; Secure"]);
    await response.body!.cancel("client stopped");
    expect(cancel).toHaveBeenCalledExactlyOnceWith("client stopped");
    metrics.respond(new Response(null, { status: 204 }));
    expect(captured.points).toHaveLength(1);
  });

  it("records distinct request IDs and sanitized failures through the API boundary", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const captured = captureMetrics();
    const env = { AUTH_ORIGIN: "https://loomind.test", SESSION_SECRET: "test-signing-secret-at-least-32-bytes", METRICS: captured.dataset } as Env;
    const [a, b] = await Promise.all([
      worker.fetch(new Request("https://loomind.test/api/auth/session?secret=never-log"), env),
      worker.fetch(new Request("https://loomind.test/api/unknown/never-log"), env),
    ]);
    expect(a.status).toBe(200); expect(b.status).toBe(404);
    expect(a.headers.get("X-Request-Id")).not.toBe(b.headers.get("X-Request-Id"));
    expect(a.headers.get("X-Frame-Options")).toBe("DENY");
    expect(a.headers.get("Referrer-Policy")).toBe("no-referrer");
    Object.defineProperty(env, "SESSION_SECRET", { get() { const e = new Error("private-message"); e.name = "private-name"; throw e; } });
    const failed = await worker.fetch(new Request("https://loomind.test/api/auth/session", { headers: { Cookie: "__Host-loomind-session=never-log" } }), env);
    expect(failed.status).toBe(503); expect(captured.points).toHaveLength(3);
    expect(JSON.stringify(captured.points)).not.toMatch(/never-log|private-message|private-name|test-signing-secret/);
    expect(captured.records()[2]).toMatchObject({ event: "api_request", status: 503, outcome: "server_error", app_sample_interval: 1 });
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(String(errorLog.mock.calls[0][0])).not.toMatch(/never-log|private-message|private-name|test-signing-secret/);
    expect(JSON.parse(String(errorLog.mock.calls[0][0]))).toMatchObject({ event: "unhandled_api_error", route: "/api/auth/session", method: "GET" });
  });

  it("always records 5xx server_error events at sample interval 1 even when random sampling rejects", () => {
    vi.mocked(Math.random).mockReturnValue(0.9999);
    const captured = captureMetrics();
    const metrics = new RequestMetrics(new Request("https://loomind.test/api/mindmaps"), captured.dataset);
    metrics.respond(new Response(null, { status: 503 }));
    expect(captured.points).toHaveLength(1);
    expect(captured.records()[0]).toMatchObject({ event: "api_request", status: 503, outcome: "server_error", app_sample_interval: 1 });
  });

  it("always records non-completed AI outcomes at sample interval 1 even when random sampling rejects", () => {
    vi.mocked(Math.random).mockReturnValue(0.9999);
    const captured = captureMetrics();
    for (const outcome of ["cancelled", "timeout", "invalid_output", "upstream_error"] as const) {
      const metrics = new RequestMetrics(new Request("https://loomind.test/api/ai/stream"), captured.dataset);
      metrics.startAi("pro", "pro").finish(outcome, 0);
    }
    expect(captured.points).toHaveLength(4);
    expect(captured.records().map((r) => ({ outcome: r.outcome, interval: r.app_sample_interval }))).toEqual([
      { outcome: "cancelled", interval: 1 },
      { outcome: "timeout", interval: 1 },
      { outcome: "invalid_output", interval: 1 },
      { outcome: "upstream_error", interval: 1 },
    ]);
  });

  it("records one AI outcome with first substantive text time and the same request correlation", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const captured = captureMetrics();
    const metrics = new RequestMetrics(new Request("https://loomind.test/api/ai/stream"), captured.dataset);
    const generation = metrics.startAi("pro", "pro");
    generation.intent({ intent: "generate_map", groundingUsed: "user_sources" });
    metrics.respond(new Response(null, { headers: { ETag: '"12-hn-abcdef12"' } }));
    generation.text(" \n"); now = 250; generation.text("private model output"); now = 500;
    generation.finish("cancelled", 20); generation.finish("completed", 99);
    expect(captured.points).toHaveLength(2);
    expect(captured.records()[0].revision).toBe(12);
    expect(captured.records()[1]).toMatchObject({ event: "ai_generation", provider: "pro", tier: "pro", request_id: metrics.requestId,
      outcome: "cancelled", first_text_ms: 250, duration_ms: 500, output_bytes: 20, status: -1, app_sample_interval: 1 });
    expect(captured.points[1].blobs?.slice(8)).toEqual(["", "", "user_sources", "generate_map"]);
    expect(captured.records()[0].request_id).toBe(captured.records()[1].request_id);
    expect(JSON.stringify(captured.points)).not.toContain("private model output");
  });

  it("distinguishes measured zero, skipped and absent stages without shifting v1 columns", () => {
    const captured = captureMetrics();
    const metrics = new RequestMetrics(new Request("https://loomind.test/api/ai/stream"), captured.dataset);
    const measured = metrics.startAi("pro", "pro");
    measured.stage({ routerMs: 0, searchMs: NaN, mediaCacheHit: true, routerModelUsed: true, imageMatcherLlmUsed: true });
    measured.finish("timeout", 0);
    metrics.startAi("pro", "pro").finish("cancelled", 0);
    expect(captured.points[0].blobs?.slice(8)).toEqual(["", "", "", "", "stages_v2"]);
    expect(captured.points[0].doubles?.slice(6)).toEqual([1, 0, -1, -1, 2, 9, -1, -1]);
    expect(captured.points[1].doubles).toHaveLength(7);
    expect(captured.points[1].blobs).toHaveLength(8);
  });

  it("uses explicit sentinels for unavailable fields instead of reporting zero", () => {
    const captured = captureMetrics();
    const metrics = new RequestMetrics(new Request("https://loomind.test/api/ai/stream"), captured.dataset);
    metrics.document(-5); metrics.version(Number.NaN);
    metrics.startAi("pro", "pro").finish("timeout", 0);
    expect(captured.records()[0]).toMatchObject({ first_text_ms: -1, output_bytes: 0, document_bytes: -1, revision: -1, status: -1 });
  });

  it.each([0.0999, 0.1, 0.9999])("makes one 10%% sampling decision per request at %s", (random) => {
    const choose = vi.mocked(Math.random).mockReturnValue(random);
    const captured = captureMetrics();
    const metrics = new RequestMetrics(new Request("https://loomind.test/api/ai/stream"), captured.dataset);
    metrics.respond(new Response(null));
    metrics.startAi("pro", "pro").finish("completed", 1);
    expect(choose).toHaveBeenCalledTimes(1);
    expect(captured.points).toHaveLength(random < 0.1 ? 2 : 0);
  });

  it("keeps sampling indexes bounded even for the longest route and never indexes a UUID", () => {
    for (const path of [
      "/api/workspaces/private/templates/private/copies",
      "/api/mindmaps/11111111-1111-4111-8111-111111111111/revisions/42/milestone",
      "/api/v1/maps/11111111-1111-4111-8111-111111111111/reviews/99/reply",
    ]) {
      const captured = captureMetrics();
      const metrics = new RequestMetrics(new Request(`https://loomind.test${path}`), captured.dataset);
      metrics.respond(new Response(null, { status: 503 }));
      const index = String(captured.points[0].indexes![0]);
      expect(new TextEncoder().encode(index).byteLength).toBeLessThanOrEqual(96);
      expect(index).not.toContain("11111111-1111-4111-8111-111111111111");
      expect(index).not.toContain(metrics.requestId);
    }
  });

  it("keeps responses and AI completion working when the binding is missing or throws", async () => {
    const info = vi.spyOn(console, "info"); const error = vi.spyOn(console, "error");
    const write = vi.fn(() => { throw new Error("sensitive binding failure"); });
    for (const dataset of [undefined, { writeDataPoint: write }]) {
      const metrics = new RequestMetrics(new Request("https://loomind.test/api/ai/stream"), dataset);
      expect(await metrics.respond(new Response("still works")).text()).toBe("still works");
      const generation = metrics.startAi("pro", "pro");
      expect(() => generation.finish("completed", 1)).not.toThrow();
      generation.finish("completed", 1);
    }
    expect(write).toHaveBeenCalledTimes(2);
    expect(info).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
  });
});
