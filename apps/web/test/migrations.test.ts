import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { applyMigrations } from "./fixtures/migrations.js";

it("rolls back only the failing migration and can retry its version in isolation", async () => {
  const platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  try {
    const db = platform.env.DB;
    const tables = () => db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name IN ('mindmaps', 'workspaces', 'ai_usage_daily') ORDER BY name`).all();
    await db.prepare("CREATE TABLE workspace_members (fixture TEXT)").run();
    await expect(applyMigrations(db, 1, 4)).rejects.toThrow(/workspace_members/);
    expect(await tables()).toMatchObject({ results: [{ name: "mindmaps" }] });

    await db.prepare("DROP TABLE workspace_members").run();
    await applyMigrations(db, 4, 4);
    expect(await tables()).toMatchObject({ results: [{ name: "mindmaps" }, { name: "workspaces" }] });
  } finally {
    await platform.dispose();
  }
});
