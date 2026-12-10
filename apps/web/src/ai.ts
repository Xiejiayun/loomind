import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "@mindmap/core/i18n";
import {
  createHttpAiTransport,
  type AiConfigResponse,
  type AiSourcePassageInput,
  type AiStreamMeta,
  type AiTier,
  type EditorAiRuntime,
} from "@mindmap/editor";

const sharedTransport = createHttpAiTransport("/api/ai/stream", (input, init) =>
  fetch(input, {
    ...init,
    headers: { "X-Loomind-Locale": getLocale(), ...init?.headers },
  }),
);

const AI_CONFIG_CACHE_TTL_MS = 5 * 60 * 1000;
const aiConfigCache = new Map<string, { config: AiConfigResponse; fetchedAt: number }>();

function cacheKey(tier: AiTier, owner?: string): string {
  return `${owner ?? "anonymous"}::${tier}`;
}

export function clearAiConfigCache(): void {
  aiConfigCache.clear();
}

export function getCachedAiConfig(tier: AiTier, owner?: string): AiConfigResponse | null {
  const entry = aiConfigCache.get(cacheKey(tier, owner));
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > AI_CONFIG_CACHE_TTL_MS) {
    aiConfigCache.delete(cacheKey(tier, owner));
    return null;
  }
  return entry.config;
}

export function setCachedAiConfig(tier: AiTier, config: AiConfigResponse, owner?: string): void {
  aiConfigCache.set(cacheKey(tier, owner), { config, fetchedAt: Date.now() });
}

export async function fetchAiConfig(tier: AiTier, owner?: string): Promise<AiConfigResponse | null> {
  try {
    const response = await fetch(`/api/ai/config?tier=${encodeURIComponent(tier)}`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-Loomind-Locale": getLocale() },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as AiConfigResponse;
    setCachedAiConfig(tier, data, owner);
    return data;
  } catch {
    return null;
  }
}

export function useWebAiRuntime(tier: AiTier, onUpgradeToPro?: () => void, owner?: string): EditorAiRuntime {
  const initialCached = getCachedAiConfig(tier, owner);
  const [config, setConfig] = useState<AiConfigResponse | null>(initialCached);
  const [loading, setLoading] = useState(!initialCached);
  const versionRef = useRef(0);

  const refresh = useCallback(() => {
    const reqVersion = ++versionRef.current;
    setLoading(true);
    void fetchAiConfig(tier, owner).then((next) => {
      if (reqVersion !== versionRef.current) return;
      if (next) setConfig(next);
      setLoading(false);
    });
  }, [tier, owner]);

  useEffect(() => {
    const cached = getCachedAiConfig(tier, owner);
    if (cached) {
      setConfig(cached);
      setLoading(false);
      return;
    }
    const reqVersion = ++versionRef.current;
    setConfig(null);
    setLoading(true);
    void fetchAiConfig(tier, owner).then((next) => {
      if (reqVersion !== versionRef.current) return;
      if (next) setConfig(next);
      setLoading(false);
    });
    return () => {
      versionRef.current += 1;
    };
  }, [tier, owner]);

  const onMeta = useCallback((meta: AiStreamMeta) => {
    versionRef.current += 1;
    setConfig((prev) => {
      const next: AiConfigResponse = {
        tier: meta.tier,
        available: true,
        webSearchAvailable: meta.webSearchRequired || prev?.webSearchAvailable,
        webSearchRequired: meta.webSearchRequired ?? prev?.webSearchRequired,
        azureBingAvailable: prev?.azureBingAvailable,
        multiModelCouncilAvailable: prev?.multiModelCouncilAvailable,
        docIntelligenceAvailable: prev?.docIntelligenceAvailable,
        semanticSearchAvailable: prev?.semanticSearchAvailable,
        criticModelLabel: prev?.criticModelLabel,
        isMock: meta.isMock,
        providerLabel: meta.providerLabel,
        modelLabel: meta.modelLabel,
        dailyLimit: meta.dailyLimit,
        remainingToday: meta.remainingToday,
        requiresLogin: prev?.requiresLogin ?? false,
      };
      setCachedAiConfig(tier, next, owner);
      return next;
    });
  }, [tier, owner]);

  const onParseDocument = useCallback(async (file: File) => {
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch("/api/ai/parse-document", {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-Loomind-Locale": getLocale() },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => null)) as
      | { fileName?: string; passages?: AiSourcePassageInput[]; pageCount?: number; error?: string }
      | null;
    if (!res.ok || !data?.passages) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return {
      fileName: data.fileName || file.name,
      passages: data.passages,
      pageCount: data.pageCount ?? 1,
    };
  }, []);

  return useMemo<EditorAiRuntime>(
    () => ({
      tier,
      transport: sharedTransport,
      config,
      loading,
      onMeta,
      onRefreshConfig: refresh,
      onUpgradeToPro,
      onParseDocument,
    }),
    [tier, config, loading, onMeta, refresh, onUpgradeToPro, onParseDocument],
  );
}
