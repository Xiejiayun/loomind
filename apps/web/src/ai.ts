import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "@mindmap/core/i18n";
import {
  createHttpAiTransport,
  type AiConfigResponse,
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

export async function fetchAiConfig(tier: AiTier): Promise<AiConfigResponse | null> {
  try {
    const response = await fetch(`/api/ai/config?tier=${encodeURIComponent(tier)}`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-Loomind-Locale": getLocale() },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    return (await response.json()) as AiConfigResponse;
  } catch {
    return null;
  }
}

export function useWebAiRuntime(tier: AiTier, onUpgradeToPro?: () => void): EditorAiRuntime {
  const [config, setConfig] = useState<AiConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const versionRef = useRef(0);

  const refresh = useCallback(() => {
    const reqVersion = ++versionRef.current;
    setLoading(true);
    void fetchAiConfig(tier).then((next) => {
      if (reqVersion !== versionRef.current) return;
      if (next) setConfig(next);
      setLoading(false);
    });
  }, [tier]);

  useEffect(() => {
    const reqVersion = ++versionRef.current;
    setLoading(true);
    void fetchAiConfig(tier).then((next) => {
      if (reqVersion !== versionRef.current) return;
      if (next) setConfig(next);
      setLoading(false);
    });
    return () => {
      versionRef.current += 1;
    };
  }, [tier]);

  const onMeta = useCallback((meta: AiStreamMeta) => {
    versionRef.current += 1;
    setConfig((prev) => ({
      tier: meta.tier,
      available: true,
      isMock: meta.isMock,
      providerLabel: meta.providerLabel,
      modelLabel: meta.modelLabel,
      dailyLimit: meta.dailyLimit,
      remainingToday: meta.remainingToday,
      requiresLogin: prev?.requiresLogin ?? false,
    }));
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
    }),
    [tier, config, loading, onMeta, refresh, onUpgradeToPro],
  );
}
