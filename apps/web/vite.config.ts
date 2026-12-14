import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolveLocalPorts } from "../../scripts/local-ports.mjs";

const { webPort, workerOrigin } = resolveLocalPorts();

function resolveLoroWebPaths(): { webEntry: string; wasmUrlImport: string } {
  const requireFromWeb = createRequire(import.meta.url);
  const coreLoroEntry = requireFromWeb.resolve("@mindmap/core/loro");
  const requireFromCore = createRequire(coreLoroEntry);
  const loroDir = dirname(requireFromCore.resolve("loro-crdt/package.json"));
  return {
    webEntry: join(loroDir, "web", "index.js"),
    wasmUrlImport: `${join(loroDir, "web", "loro_wasm_bg.wasm")}?url`,
  };
}

function loroStreamingWasmPlugin(): Plugin {
  const virtualId = "\0loro-crdt-streaming";
  const { webEntry, wasmUrlImport } = resolveLoroWebPaths();

  return {
    name: "loomind-loro-streaming-wasm",
    enforce: "pre",
    resolveId(source) {
      if (source === "loro-crdt") return virtualId;
      return null;
    },
    load(id) {
      if (id !== virtualId) return null;
      return [
        `import init from ${JSON.stringify(webEntry)};`,
        `import wasmUrl from ${JSON.stringify(wasmUrlImport)};`,
        `await init({ module_or_path: wasmUrl });`,
        `export * from ${JSON.stringify(webEntry)};`,
      ].join("\n");
    },
  };
}

export default defineConfig({
  plugins: [loroStreamingWasmPlugin(), react(), tailwindcss()],
  optimizeDeps: {
    exclude: ["loro-crdt"],
    esbuildOptions: {
      target: "esnext",
    },
  },
  build: {
    target: "esnext",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (!normalized.includes("/node_modules/")) return;
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/scheduler/")
          ) {
            return "vendor-react";
          }
          if (normalized.includes("/@radix-ui/") || normalized.includes("/cmdk/")) {
            return "vendor-ui";
          }
          if (normalized.includes("/@tiptap/") || normalized.includes("/prosemirror-")) {
            return "vendor-tiptap";
          }
          if (normalized.includes("/lucide-react/")) {
            return "vendor-icons";
          }
          if (normalized.includes("/@dnd-kit/")) {
            return "vendor-dnd";
          }
        },
      },
    },
  },
  server: {
    port: webPort,
    strictPort: true,
    proxy: { "/api": workerOrigin },
  },
});
