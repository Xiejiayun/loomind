import { fileURLToPath } from "node:url";
import { build } from "vite";

await build({
  configFile: false,
  publicDir: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  ssr: { noExternal: true },
  build: {
    target: "node22",
    ssr: "apps/web/scripts/local-agent-entry.mjs",
    outDir: "dist/loomind-agent",
    emptyOutDir: false,
    rollupOptions: { output: { inlineDynamicImports: true, entryFileNames: "loomind-mcp.mjs" } },
  },
});
