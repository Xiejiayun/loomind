import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scripts/editor.perf.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
