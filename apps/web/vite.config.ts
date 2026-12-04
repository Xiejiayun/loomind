import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "loro-crdt": "loro-crdt/base64",
    },
  },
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
