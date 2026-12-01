import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestHarness } from "wrangler";

const server = createTestHarness({ workers: [
  { config: {
    name: "flux-runtime", main: fileURLToPath(new URL("./fixtures/flux-runtime.ts", import.meta.url)),
    compatibility_date: "2026-11-24", services: [{ binding: "UPSTREAM", service: "flux-upstream" }],
  } },
  { config: {
    name: "flux-upstream", main: fileURLToPath(new URL("./fixtures/flux-upstream.ts", import.meta.url)),
    compatibility_date: "2026-11-24",
  } },
] });

beforeAll(async () => { await server.listen(); }, 30_000);
afterAll(async () => { await server.close(); });

it("flushes PCM through real workerd WebSockets and accepts a clean close without a status code", async () => {
  const response = await server.fetch("/");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ text: "Read 5120 bytes." });
}, 10_000);
