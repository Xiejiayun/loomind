import { defineConfig } from "@playwright/test";
import { resolveLocalPorts } from "./scripts/local-ports.mjs";

const { previewOrigin: baseURL, previewPort } = resolveLocalPorts(process.env, { forPlaywright: true });

export default defineConfig({
  testDir: "./apps/web/e2e",
  outputDir: "./.tmp/mobile-tests",
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  use: { baseURL, locale: "en-US", isMobile: true, hasTouch: true,
    screenshot: "only-on-failure", trace: process.env.CI ? "retain-on-failure" : "off" },
  projects: [
    { name: "chromium-320", use: { browserName: "chromium", viewport: { width: 320, height: 640 } } },
    { name: "webkit-390", use: { browserName: "webkit", viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: `node node_modules/vite/bin/vite.js preview --config e2e/preview.config.ts --host 127.0.0.1 --port ${previewPort} --strictPort`,
    cwd: "./apps/web",
    url: baseURL,
    reuseExistingServer: false,
  },
});
