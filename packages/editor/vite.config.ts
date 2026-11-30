import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    emptyOutDir: false,
    rollupOptions: {
      input: "src/styles.css",
      output: { assetFileNames: "[name][extname]" },
    },
  },
});
