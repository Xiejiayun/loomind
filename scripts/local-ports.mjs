function numberSetting(env, name, fallback) {
  const value = env[name];
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a non-negative decimal integer.`);
  return Number(value);
}

export function resolveLocalPorts(env = process.env) {
  const offset = numberSetting(env, "LOOMIND_PORT_OFFSET", 0);
  const inspectorPort = 9229 + offset;
  if (inspectorPort > 65535) throw new Error("LOOMIND_PORT_OFFSET must be between 0 and 56306.");
  const webPort = numberSetting(env, "LOOMIND_DEV_PORT", 5173 + offset);
  const workerPort = 8787 + offset;
  const previewPort = 4197 + offset;
  if (webPort < 1 || webPort > 65535 || [workerPort, inspectorPort, previewPort].includes(webPort)) {
    throw new Error("LOOMIND_DEV_PORT must be 1–65535 and distinct from the Worker, inspector and Playwright ports.");
  }
  return {
    webPort, workerPort, inspectorPort, previewPort,
    authOrigin: `http://localhost:${webPort}`,
    workerOrigin: `http://127.0.0.1:${workerPort}`,
    previewOrigin: `http://127.0.0.1:${previewPort}`,
    persistTo: offset ? `.wrangler/state-${offset}` : ".wrangler/state",
  };
}
