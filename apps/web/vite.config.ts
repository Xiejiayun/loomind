import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function loroStreamingWasmPlugin(): Plugin {
  const virtualId = "\0loro-crdt-streaming";
  const webEntry = fileURLToPath(
    new URL("../../packages/core/node_modules/loro-crdt/web/index.js", import.meta.url),
  );
  const wasmUrlImport = `${fileURLToPath(
    new URL("../../packages/core/node_modules/loro-crdt/web/loro_wasm_bg.wasm", import.meta.url),
  )}?url`;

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
          if (!id.includes("node_modules")) return;
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/")) {
            return "vendor-react";
          }
          if (id.includes("/@radix-ui/") || id.includes("/cmdk/")) {
            return "vendor-ui";
          }
          if (id.includes("/lucide-react/")) {
            return "vendor-icons";
          }
          if (id.includes("/@dnd-kit/")) {
            return "vendor-dnd";
          }
        },
      },
    },
  },
  server: {
    port: Number(process.env.LOOMIND_DEV_PORT ?? 5173),
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
});
