import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpus, platform, release } from "node:os";
import { expect, it, vi } from "vitest";
import { clearProviderCapabilityCache, runProOpenAiStream } from "../worker/ai-providers.js";

const warmup = 1, samples = 5, chunkChars = 8;
const root = {
  title: "Streaming response benchmark",
  children: Array.from({ length: 10 }, (_, branch) => ({
    title: `System component ${branch}`,
    note: `Component ${branch}: ${"Detailed mechanism, evidence, and implementation constraints. ".repeat(4)}`,
    children: Array.from({ length: 9 }, (_, leaf) => ({
      title: `Component ${branch} requirement ${leaf}`,
      note: `Requirement ${leaf}: ${"Detailed mechanism, evidence, and implementation constraints. ".repeat(4)}`,
    })),
  })),
};
// An omitted optional plan previously made every token re-parse the entire accumulated map.
const output = { root, summary: "Completed streaming response benchmark" };
const text = JSON.stringify(output);
const chunks = Array.from({ length: Math.ceil(text.length / chunkChars) }, (_, index) => text.slice(index * chunkChars, (index + 1) * chunkChars));
const sse = chunks.map((delta) => `data: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`).join("");
const env = { PRO_LLM_BASE_URL: "https://fixture.test/v1", PRO_LLM_API_KEY: "fixture-only", PRO_LLM_API_MODE: "responses" } as Env;

it("records local provider-stream processing with identical final maps", async () => {
  const results: Array<Record<string, unknown>> = [];
  const originalNow = Date.now, originalParse = JSON.parse;
  try {
    for (const tokenIntervalMs of [0, 10]) {
      const times: number[] = [];
      let parseCalls = 0, parseChars = 0, digest = "";
      for (let sample = -warmup; sample < samples; sample++) {
        clearProviderCapabilityCache();
        let token = 0, now = 1_000_000;
        let finalMap: unknown;
        parseCalls = 0;
        parseChars = 0;
        Date.now = () => now;
        JSON.parse = (input, reviver) => {
          if (!String(input).startsWith('{"type":"response.output_text.delta",')) {
            parseCalls += 1;
            parseChars += String(input).length;
          }
          return originalParse(input, reviver);
        };
        const response = new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
        vi.stubGlobal("fetch", async () => response);
        const start = performance.now();
        await runProOpenAiStream(env, {
          tier: "pro", intent: "generate_map", prompt: "Explain these system components", targetTopicId: "root", locale: "en", searchResults: [],
        }, (event, data) => {
          if (event === "map_patch") finalMap = (data as { partial: unknown }).partial;
        }, new AbortController().signal, () => { now = 1_000_000 + token++ * tokenIntervalMs; });
        const elapsed = performance.now() - start;
        if (sample >= 0) times.push(elapsed);
        expect(finalMap).toEqual(output);
        digest = createHash("sha256").update(JSON.stringify(finalMap)).digest("hex");
      }
      times.sort((a, b) => a - b);
      results.push({ token_interval_ms: tokenIntervalMs, p50_ms: times[Math.ceil(samples * 0.5) - 1], p95_ms: times[Math.ceil(samples * 0.95) - 1], parse_calls: parseCalls, parse_input_chars: parseChars, final_sha256: digest });
    }
  } finally {
    Date.now = originalNow;
    JSON.parse = originalParse;
    vi.unstubAllGlobals();
    clearProviderCapabilityCache();
  }
  console.info(JSON.stringify({ event: "ai_stream_performance", node: process.version, platform: platform(), os: release(), cpu: cpus()[0]?.model,
    source_sha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: Boolean(execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()), warmup, samples, topics: 101,
    output_chars: text.length, sse_bytes: Buffer.byteLength(sse), tokens: chunks.length, chunk_chars: chunkChars, results }));
});
