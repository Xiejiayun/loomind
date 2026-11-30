import tailwindcss from "@tailwindcss/vite";
import { cpSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), {
    name: "pdf-font-assets",
    closeBundle() {
      cpSync(new URL("./src/fonts/", import.meta.url), new URL("./dist/fonts/", import.meta.url), { recursive: true });
    },
  }],
  build: {
    emptyOutDir: false,
    rollupOptions: {
      input: "src/styles.css",
      output: { assetFileNames: "[name][extname]" },
    },
  },
});
