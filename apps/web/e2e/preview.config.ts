import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [{
    name: "loomind-fixture-preview",
    configurePreviewServer({ config, middlewares }) {
      if (!existsSync(resolve(config.root, config.build.outDir, "index.html"))) {
        throw new Error("Build the web app before starting the Playwright preview.");
      }
      middlewares.use("/api", (request, response) => {
        const error = "No API fixture matched. Register a Playwright route or use the local Worker harness.";
        const resource = request.url?.match(/^\/[a-z][\w-]*/i)?.[0] ?? "";
        config.logger.warn(`[fixture preview] ${request.method} /api${resource}: ${error}`);
        response.writeHead(501, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        response.end(JSON.stringify({ code: "UNHANDLED_FIXTURE_API", error }));
      });
    },
  }],
});
