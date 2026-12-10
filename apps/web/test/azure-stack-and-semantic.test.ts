import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createRichText, createTopic, getTemplate } from "@mindmap/core";
import worker, { SESSION_TTL_SECONDS } from "../worker/auth.js";
import { buildPassagesFromAzureDocIntelResult } from "../worker/doc-intelligence.js";
import { queryKnowledgeForSubject, syncKnowledgeIndex } from "../worker/knowledge.js";
import { searchBeforeGenerationDetailed } from "../worker/ai-search.js";
import { runMaintenance } from "../worker/maintenance.js";

const origin = "https://azure-stack.test";
const sessionSecret = "test-only-azure-stack-session-secret-32-bytes";
let platform: PlatformProxy<Env>;
let baseEnv: Env;

function splitSql(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  let inTrigger = false;
  for (const rawLine of sql.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("--")) continue;
    current = current ? `${current}\n${rawLine}` : rawLine;
    if (/^CREATE\s+TRIGGER\b/i.test(current.trim())) inTrigger = true;
    if (inTrigger) {
      if (/\bEND\s*;\s*$/i.test(line)) {
        out.push(current.trim().replace(/;$/, ""));
        current = "";
        inTrigger = false;
      }
    } else if (line.endsWith(";")) {
      out.push(current.trim().replace(/;$/, ""));
      current = "";
    }
  }
  if (current.trim()) out.push(current.trim().replace(/;$/, ""));
  return out;
}

async function signSessionCookie(sub: string, email: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origin)
    .setAudience("__Host-loomind-session")
    .setSubject(sub)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + SESSION_TTL_SECONDS)
    .sign(new TextEncoder().encode(sessionSecret));
  return `__Host-loomind-session=${jwt}`;
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8");
    for (const stmt of splitSql(sql)) {
      await platform.env.DB.prepare(stmt).run();
    }
  }
  baseEnv = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    SESSION_SECRET: sessionSecret,
    GOOGLE_CLIENT_ID: "unit-client",
    TURNSTILE_SITE_KEY: "site",
    TURNSTILE_SECRET: "secret",
  } as unknown as Env;
}, 30_000);

afterAll(async () => {
  await platform?.dispose();
});

beforeEach(async () => {
  await baseEnv.DB.batch([
    baseEnv.DB.prepare("DELETE FROM ai_usage_daily"),
    baseEnv.DB.prepare("DELETE FROM ai_search_cache"),
    baseEnv.DB.prepare("DELETE FROM mindmap_topic_embeddings"),
    baseEnv.DB.prepare("DELETE FROM mindmap_topic_index"),
    baseEnv.DB.prepare("DELETE FROM mindmaps"),
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Azure $50 stack: Document Intelligence, Bing Grounding + D1 Cache, and BM25 + Semantic Knowledge Search", () => {
  it("parses Azure Document Intelligence layouts into page-located passages and serves /api/ai/parse-document", async () => {
    const directPassages = buildPassagesFromAzureDocIntelResult(
      {
        paragraphs: [
          { content: "Page header ignored", role: "pageHeader", boundingRegions: [{ pageNumber: 1 }] },
          { content: "Executive Summary: Q4 revenue grew 42% YoY.", boundingRegions: [{ pageNumber: 1 }] },
          { content: "Risk Factors: Cloud egress costs increased by 18%.", boundingRegions: [{ pageNumber: 3 }] },
        ],
        pages: [{ pageNumber: 1 }, { pageNumber: 2 }, { pageNumber: 3 }],
      },
      "AnnualReport.pdf",
      "pdf",
    );
    expect(directPassages).toHaveLength(2);
    expect(directPassages[0]).toMatchObject({ sourceName: "AnnualReport.pdf", sourceKind: "pdf", locator: "p.1" });
    expect(directPassages[1]).toMatchObject({ locator: "p.3" });

    const cookie = await signSessionCookie("doc-user", "doc@example.test");
    const envWithAzure = {
      ...baseEnv,
      AZURE_DOC_INTEL_ENDPOINT: "https://docintel.cognitiveservices.azure.com",
      AZURE_DOC_INTEL_API_KEY: "azure-doc-key",
    } as unknown as Env;

    // 1) Unauthenticated rejected with 401
    expect(
      (await worker.fetch(new Request(`${origin}/api/ai/parse-document`, { method: "POST", headers: { Origin: origin } }), envWithAzure)).status,
    ).toBe(401);

    // 2) Plain text / Markdown parsed locally with zero Azure fetch calls
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(":analyze")) {
        return new Response(null, {
          status: 202,
          headers: { "Operation-Location": "https://docintel.cognitiveservices.azure.com/documentintelligence/documentModels/prebuilt-layout/analyzeResults/job-1" },
        });
      }
      if (url.includes("/analyzeResults/job-1")) {
        return Response.json({
          status: "succeeded",
          analyzeResult: {
            pages: [{ pageNumber: 1 }, { pageNumber: 2 }],
            paragraphs: [
              { content: "Architecture Spec: Workers + D1 storage.", boundingRegions: [{ pageNumber: 1 }] },
              { content: "Benchmarks: P95 latency 14ms.", boundingRegions: [{ pageNumber: 2 }] },
            ],
          },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const mdForm = new FormData();
    mdForm.append("file", new File(["# PRD\n\nThis is a markdown specification with concrete requirements."], "spec.md", { type: "text/markdown" }));
    const mdRes = await worker.fetch(
      new Request(`${origin}/api/ai/parse-document`, {
        method: "POST",
        headers: { Origin: origin, Cookie: cookie },
        body: mdForm,
      }),
      envWithAzure,
    );
    expect(mdRes.status).toBe(200);
    const mdBody = await mdRes.json() as { provider: string; passages: Array<{ sourceKind: string }> };
    expect(mdBody.provider).toBe("local_text");
    expect(mdBody.passages.length).toBeGreaterThanOrEqual(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3) PDF triggers Azure Document Intelligence submit + poll and returns page-located passages
    const pdfForm = new FormData();
    pdfForm.append("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "report.pdf", { type: "application/pdf" }));
    const pdfRes = await worker.fetch(
      new Request(`${origin}/api/ai/parse-document`, {
        method: "POST",
        headers: { Origin: origin, Cookie: cookie },
        body: pdfForm,
      }),
      envWithAzure,
    );
    expect(pdfRes.status).toBe(200);
    const pdfBody = await pdfRes.json() as { provider: string; pageCount: number; passages: Array<{ locator?: string; quote: string }> };
    expect(pdfBody.provider).toBe("azure_doc_intelligence");
    expect(pdfBody.pageCount).toBe(2);
    expect(pdfBody.passages[0].locator).toBe("p.1");
    expect(pdfBody.passages[1].locator).toBe("p.2");
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // 4) Unconfigured Azure Doc Intel returns honest 503 on binary PDF
    const uncfgForm = new FormData();
    uncfgForm.append("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "report.pdf", { type: "application/pdf" }));
    const uncfgRes = await worker.fetch(
      new Request(`${origin}/api/ai/parse-document`, {
        method: "POST",
        headers: { Origin: origin, Cookie: cookie },
        body: uncfgForm,
      }),
      baseEnv,
    );
    expect(uncfgRes.status).toBe(503);
  });

  it("caches Azure Bing Grounding responses in D1 ai_search_cache across calls and cleans expired cache rows in maintenance", async () => {
    const bingFetch = vi.fn(async () =>
      Response.json({
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "Azure Document Intelligence F0 offers 500 free pages per month.",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/overview",
                    title: "Azure Document Intelligence Overview",
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", bingFetch);

    const envWithBing = {
      ...baseEnv,
      AZURE_BING_GROUNDING_ENDPOINT: "https://my-foundry.openai.azure.com",
      AZURE_BING_GROUNDING_API_KEY: "bing-secret",
      AZURE_BING_GROUNDING_MODEL: "gpt-4.1-mini",
    } as unknown as Env;

    const emit = vi.fn();
    const req = {
      tier: "pro" as const,
      intent: "generate_map" as const,
      prompt: "Azure Document Intelligence official pricing and limits",
      locale: "en" as const,
      targetTopicId: "root",
    };

    const first = await searchBeforeGenerationDetailed(envWithBing, req, emit, new AbortController().signal, {
      subject: "bing-user-1",
      groundingPolicy: "web_verify",
    });
    expect(first.usedWebSearch).toBe(true);
    expect(first.providers).toEqual(["azure_bing"]);
    expect(first.sources).toHaveLength(1);
    expect(bingFetch).toHaveBeenCalledTimes(1);

    // Second call with NO edge cache hits persistent D1 `ai_search_cache` -> 0 extra Azure calls!
    const second = await searchBeforeGenerationDetailed(envWithBing, req, emit, new AbortController().signal, {
      subject: "bing-user-2",
      groundingPolicy: "web_verify",
    });
    expect(second.sources).toHaveLength(1);
    expect(bingFetch).toHaveBeenCalledTimes(1);

    // Expire the D1 cache row and verify maintenance prunes it
    await baseEnv.DB.prepare("UPDATE ai_search_cache SET expires_at_ms = ?").bind(Date.now() - 1_000).run();
    const report = await runMaintenance(baseEnv, { skipBackup: true });
    expect(report.prunedSearchCache).toBe(1);
  });

  it("ranks knowledge search by BM25 relevance + optional Azure Embeddings semantic RRF while strictly enforcing tenant ACL", async () => {
    const ownerA = "sem-owner-a";
    const ownerB = "sem-owner-b";
    const mapOldExactId = crypto.randomUUID();
    const mapNewBodyId = crypto.randomUUID();
    const mapOtherUserId = crypto.randomUUID();

    // Seed 3 maps:
    // - mapOldExactId (ownerA, older): title directly matches "Kubernetes Autoscaling"
    // - mapNewBodyId (ownerA, newer): unrelated title, mentions "Kubernetes Autoscaling" once in note, plus semantic match "Container Elasticity"
    // - mapOtherUserId (ownerB, newest): exact same vector as query -> MUST NEVER leak to ownerA!
    await baseEnv.DB.batch([
      baseEnv.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, updated_at) VALUES (?, ?, 'K8s Old', 1, '{}', '2025-01-01T00:00:00.000Z')").bind(mapOldExactId, ownerA),
      baseEnv.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, updated_at) VALUES (?, ?, 'Infra New', 1, '{}', '2026-06-01T00:00:00.000Z')").bind(mapNewBodyId, ownerA),
      baseEnv.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, updated_at) VALUES (?, ?, 'Secret Map', 1, '{}', '2026-12-01T00:00:00.000Z')").bind(mapOtherUserId, ownerB),
    ]);

    const docOld = getTemplate("blank-organic").create();
    docOld.sheets[0].rootTopic.title = createRichText("Kubernetes Autoscaling");
    docOld.sheets[0].rootTopic.children.push(createTopic("c1", "Horizontal Pod Autoscaler"));

    const docNew = getTemplate("blank-organic").create();
    docNew.sheets[0].rootTopic.title = createRichText("Cloud Operations Notes");
    docNew.sheets[0].rootTopic.children.push(
      createTopic("c2", "Container Elasticity", {
        note: { format: "markdown", text: "We briefly looked at Kubernetes Autoscaling last quarter." },
      }),
    );

    const docOther = getTemplate("blank-organic").create();
    docOther.sheets[0].rootTopic.title = createRichText("Kubernetes Autoscaling Secret");

    const envWithEmbed = {
      ...baseEnv,
      AZURE_EMBEDDING_ENDPOINT: "https://embed.openai.azure.com/embeddings",
      AZURE_EMBEDDING_API_KEY: "embed-key",
    } as unknown as Env;

    // Deterministic mock embeddings:
    // - "Elasticity" & query "elastic pod scaling" point toward [1, 0, 0]
    // - "Kubernetes Autoscaling" points toward [0.9, 0.4, 0]
    // - Everything else points toward [0, 1, 0]
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { input: string[] };
      return Response.json({
        data: body.input.map((text, index) => {
          const lower = text.toLowerCase();
          if (lower.includes("elastic")) return { index, embedding: [1, 0, 0] };
          if (lower.includes("kubernetes autoscaling")) return { index, embedding: [0.9, 0.4, 0] };
          return { index, embedding: [0, 1, 0] };
        }),
      });
    }));

    await syncKnowledgeIndex(baseEnv.DB, mapOldExactId, docOld, { force: true, env: envWithEmbed });
    await syncKnowledgeIndex(baseEnv.DB, mapNewBodyId, docNew, { force: true, env: envWithEmbed });
    await syncKnowledgeIndex(baseEnv.DB, mapOtherUserId, docOther, { force: true, env: envWithEmbed });

    // 1) Pure BM25 (no embedding env): older exact title match MUST rank ABOVE newer body-only mention
    const bm25Hits = await queryKnowledgeForSubject(baseEnv.DB, ownerA, "Kubernetes Autoscaling", 10);
    expect(bm25Hits.map((h) => h.mapId)).toEqual([mapOldExactId, mapNewBodyId]);

    // 2) Semantic query with zero exact keyword overlap finds "Container Elasticity" via Azure Embeddings,
    //    and NEVER returns ownerB's private map!
    const semanticHits = await queryKnowledgeForSubject(baseEnv.DB, ownerA, "elastic pod scaling", 10, { env: envWithEmbed });
    expect(semanticHits.length).toBeGreaterThanOrEqual(1);
    expect(semanticHits[0]).toMatchObject({ mapId: mapNewBodyId, title: "Container Elasticity", matchKind: "semantic" });
    expect(semanticHits.every((h) => h.mapId !== mapOtherUserId)).toBe(true);
  });
});
