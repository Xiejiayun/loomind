import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveLocalPorts } from "./local-ports.mjs";
import { localWorkerArgs } from "../apps/web/scripts/local-worker.mjs";

test("single-tree defaults preserve ports, local state and the explicit Vite port override", () => {
  assert.deepEqual(resolveLocalPorts({}), {
    webPort: 5173, workerPort: 8787, inspectorPort: 9229, previewPort: 4197,
    authOrigin: "http://localhost:5173", workerOrigin: "http://127.0.0.1:8787", previewOrigin: "http://127.0.0.1:4197",
    persistTo: ".wrangler/state",
  });
  assert.equal(resolveLocalPorts({ LOOMIND_DEV_PORT: "5200" }).authOrigin, "http://localhost:5200");
});

test("each worktree derives matching dev, Pro, preview, migration and browser endpoints", () => {
  const env = { LOOMIND_PORT_OFFSET: "100" };
  const ports = resolveLocalPorts(env);
  assert.equal(ports.authOrigin, "http://localhost:5273");
  assert.equal(ports.workerOrigin, "http://127.0.0.1:8887");
  assert.equal(ports.previewOrigin, "http://127.0.0.1:4297");
  assert.equal(ports.inspectorPort, 9329);
  assert.notEqual(ports.persistTo, resolveLocalPorts({}).persistTo);
  for (const mode of ["dev", "dev-pro", "preview", "db"]) {
    const args = localWorkerArgs(mode, env);
    assert.ok(args.includes("--local") && !args.includes("--remote"));
    assert.equal(args[args.indexOf("--persist-to") + 1], ports.persistTo);
    if (mode === "db") {
      assert.deepEqual(args.slice(0, 4), ["d1", "migrations", "apply", "DB"]);
      continue;
    }
    assert.equal(args[args.indexOf("--port") + 1], mode === "preview" ? "5273" : "8887");
    assert.equal(args[args.indexOf("--inspector-port") + 1], "9329");
    assert.equal(args[args.indexOf("--var") + 1], "AUTH_ORIGIN:http://localhost:5273");
    assert.equal(args.includes("wrangler.pro-local.jsonc"), mode === "dev-pro");
    assert.equal(args.includes("--assets"), mode !== "preview");
  }
  const override = { ...env, LOOMIND_DEV_PORT: "5400" };
  assert.equal(resolveLocalPorts(override).workerPort, ports.workerPort);
  assert.ok(localWorkerArgs("dev", override).includes("AUTH_ORIGIN:http://localhost:5400"));
});

test("reject invalid, colliding and overflowing ports before starting a process", () => {
  for (const raw of ["", " ", "-1", "0x10", "+20", "3.14", "5e3", "Infinity", "65536", "12xyz"]) {
    assert.throws(() => resolveLocalPorts({ LOOMIND_PORT_OFFSET: raw }), /LOOMIND_PORT_OFFSET/);
    assert.throws(() => resolveLocalPorts({ LOOMIND_DEV_PORT: raw }), /LOOMIND_DEV_PORT/);
  }
  assert.equal(resolveLocalPorts({ LOOMIND_PORT_OFFSET: "56306" }).inspectorPort, 65535);
  assert.throws(() => resolveLocalPorts({ LOOMIND_PORT_OFFSET: "56307" }), /LOOMIND_PORT_OFFSET/);
  for (const raw of ["0", "4197", "8787", "9229"]) {
    assert.throws(() => resolveLocalPorts({ LOOMIND_DEV_PORT: raw }), /LOOMIND_DEV_PORT/);
  }
  assert.throws(() => localWorkerArgs("remote", {}), /Unknown local/);
});

test("Playwright rejects browser-blocked preview ports without changing the worktree's local database", () => {
  for (const port of [5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) {
    const offset = String(port - 4197);
    const env = { LOOMIND_PORT_OFFSET: offset };
    assert.throws(() => resolveLocalPorts(env, { forPlaywright: true }), new RegExp(`LOOMIND_PORT_OFFSET=${offset}.*${port}`));
    assert.ok(localWorkerArgs("db", env).includes(`.wrangler/state-${offset}`));
  }
  for (const port of [4197, 5059, 5062, 5999, 6001, 6664, 6670, 10081, 60503]) {
    const env = { LOOMIND_PORT_OFFSET: String(port - 4197) };
    assert.deepEqual(resolveLocalPorts(env, { forPlaywright: true }), resolveLocalPorts(env));
  }
});
