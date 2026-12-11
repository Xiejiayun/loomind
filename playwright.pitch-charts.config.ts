import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import base from "./playwright.config.js";

const webServer = base.webServer;
if (!webServer || Array.isArray(webServer)) throw new Error("Pitch chart checks require the root preview server configuration.");

export default defineConfig({
  ...base,
  testDir: fileURLToPath(new URL("./apps/web/e2e/", import.meta.url)),
  testMatch: "pitch-charts.spec.ts",
  fullyParallel: false,
  workers: 1,
  use: { ...base.use, isMobile: false, hasTouch: false, trace: "retain-on-failure" },
  projects: [
    { name: "chromium-desktop", use: { browserName: "chromium", viewport: { width: 1280, height: 900 } } },
    { name: "webkit-desktop", use: { browserName: "webkit", viewport: { width: 1280, height: 900 } } },
    { name: "chromium-320", use: { browserName: "chromium", viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true } },
    { name: "webkit-390", use: { browserName: "webkit", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
  webServer: { ...webServer, cwd: fileURLToPath(new URL("./apps/web/", import.meta.url)), reuseExistingServer: false },
});
