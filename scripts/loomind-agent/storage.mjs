import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const suffix = ".loomind.json";
const digest = (data) => createHash("sha256").update(data).digest("hex");
const versionOf = (revision, hash) => `${revision}:${hash}`;

function validId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 230 && id === id.trim() &&
    !id.startsWith(".") && !/[\p{Cc}<>:"/\\|?*]/u.test(id);
}

function requireRegularFile(path) {
  if (!lstatSync(path).isFile()) throw new Error("Expected a regular local file, not a link or directory.");
}

function writeAtomic(path, text, create = false) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { flag: "wx", mode: 0o600, flush: true });
    if (create) linkSync(temporary, path);
    else renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function createStore(dir, core, readOnly = false) {
  if (!readOnly) mkdirSync(dir, { recursive: true });
  const root = realpathSync(dir);
  const stateDir = join(root, ".loomind");
  const file = join(stateDir, "reviews.sqlite");
  let connection;

  function database(write = false) {
    if (write && readOnly) throw new Error("This directory is read-only.");
    if (connection) return connection;
    if (!write && !existsSync(file)) return null;
    if (write && !existsSync(stateDir)) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    if (!lstatSync(stateDir).isDirectory()) throw new Error("The .loomind directory must not be a link.");
    if (existsSync(file)) requireRegularFile(file);
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const opened = new DatabaseSync(file, { readOnly });
    opened.exec("PRAGMA busy_timeout = 5000");
    if (!readOnly) opened.exec(`CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY, mapId TEXT NOT NULL, baseVersion TEXT NOT NULL, createdAt TEXT NOT NULL,
      ops TEXT, status TEXT NOT NULL DEFAULT 'pending', selected TEXT, action TEXT,
      revision INTEGER, hash TEXT, beforeJson TEXT, afterJson TEXT
    ); CREATE INDEX IF NOT EXISTS revisions ON reviews(mapId, revision DESC)`);
    connection = opened;
    return opened;
  }

  function transaction(run) {
    const db = database(true);
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = run(db);
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function pathFor(id) {
    if (!validId(id)) throw new Error("Invalid mapId. Use an ID returned by loomind_list_maps.");
    const name = `${id}${suffix}`;
    if (!readdirSync(root).includes(name)) throw new Error(`Unknown local map: ${id}`);
    const path = join(root, name);
    requireRegularFile(path);
    return path;
  }

  function read(id) {
    const path = pathFor(id);
    const raw = readFileSync(path, "utf8");
    const hash = digest(raw);
    const document = core.importLoomindBackup(raw.replace(/^\uFEFF/, ""));
    const head = database()?.prepare(`SELECT id, revision, hash FROM reviews WHERE mapId = ? AND
      (status = 'applied' OR (status = 'prepared' AND hash = ?)) ORDER BY revision DESC LIMIT 1`).get(id, hash);
    const revision = !head ? 1 : head.hash === hash ? head.revision : head.revision + 1;
    return { id, path, raw, document, revision, version: versionOf(revision, hash),
      lastChange: head?.hash === hash ? head.id : null, title: document.sheets[0].title || core.richTextToPlainText(document.sheets[0].rootTopic.title) || id };
  }

  function create(document) {
    if (readOnly) throw new Error("This directory is read-only.");
    const id = randomUUID();
    const text = JSON.stringify(document, null, 2);
    core.importLoomindBackup(text);
    writeAtomic(join(root, `${id}${suffix}`), text, true);
    return read(id);
  }

  function list() {
    return readdirSync(root).filter((name) => name.endsWith(suffix)).map((name) => {
      const id = name.slice(0, -suffix.length);
      try {
        const { title, revision, version } = read(id);
        return { id, title, revision, version };
      } catch (error) {
        return { id, title: id, error: error.message };
      }
    });
  }

  function requireCurrent(mapId, baseVersion) {
    const current = read(mapId);
    if (current.version !== baseVersion) throw new Error("Version conflict: read the map again and review a new proposal.");
    if (!isDeepStrictEqual(JSON.parse(current.raw.replace(/^\uFEFF/, "")), JSON.parse(JSON.stringify(current.document)))) {
      throw new Error("This file contains unsupported data. Save a compatible copy before editing.");
    }
    return current;
  }

  function propose(map, ops) {
    const commands = JSON.stringify(ops);
    const id = transaction((db) => {
      requireCurrent(map.id, map.version);
      const pending = db.prepare(`SELECT id FROM reviews WHERE mapId = ? AND baseVersion = ? AND ops = ?
        AND status IN ('pending', 'prepared')`).get(map.id, map.version, commands);
      if (pending) return pending.id;
      const reviewId = randomUUID();
      db.prepare(`INSERT INTO reviews(id, mapId, baseVersion, createdAt, ops) VALUES (?, ?, ?, ?, ?)`)
        .run(reviewId, map.id, map.version, new Date().toISOString(), commands);
      return reviewId;
    });
    return review(id);
  }

  function review(id) {
    if (typeof id !== "string" || !id) throw new Error("Expected a reviewId.");
    const row = database()?.prepare(`SELECT id, mapId, baseVersion, createdAt, ops, status, selected, revision, hash,
      CASE WHEN status = 'prepared' THEN afterJson END AS prepared
      FROM reviews WHERE id = ? AND ops IS NOT NULL`).get(id);
    if (!row) throw new Error("Unknown reviewId.");
    const { status, revision, hash, prepared, ...details } = row;
    let current, readError;
    if (status === "pending" || status === "prepared") {
      try { current = read(row.mapId); }
      catch (error) { readError = error.message; }
    }
    const applied = status === "applied" || (status === "prepared" && current?.lastChange === id);
    if (status === "prepared" && digest(prepared) !== hash) throw new Error("Recovery copy mismatch.");
    return { ...details, ops: JSON.parse(row.ops), selected: JSON.parse(row.selected ?? "[]"),
      status: applied ? "applied" : status === "rejected" ? "rejected" : current?.version !== row.baseVersion ? "stale" : status,
      ...(readError ? { readError } : {}),
      ...(status === "prepared" && !applied ? { prepared } : {}),
      ...(applied ? { revision, version: versionOf(revision, hash) } : {}) };
  }

  function queue() {
    const rows = database()?.prepare(`SELECT id, mapId, createdAt, baseVersion, status FROM reviews
      WHERE ops IS NOT NULL AND status IN ('pending', 'prepared') ORDER BY createdAt DESC, rowid DESC`).all() ?? [];
    return rows.filter((row) => row.status !== "prepared" || review(row.id).status !== "applied");
  }

  function reject(id) {
    return transaction((db) => {
      const item = review(id);
      if (item.status === "applied") throw new Error("Already applied. Use the recovery copy instead.");
      db.prepare("UPDATE reviews SET status = 'rejected' WHERE id = ?").run(id);
      return review(id);
    });
  }

  function commit(mapId, baseVersion, after, action, reviewId, selected = []) {
    const id = reviewId ?? randomUUID();
    const text = typeof after === "string" ? after : JSON.stringify(after, null, 2);
    const parsed = core.importLoomindBackup(text.replace(/^\uFEFF/, ""));
    const hash = digest(text);
    const selection = JSON.stringify(selected);
    transaction((db) => {
      const current = requireCurrent(mapId, baseVersion);
      if (isDeepStrictEqual(parsed, current.document)) throw new Error("No changes to apply.");
      if (current.lastChange) db.prepare("UPDATE reviews SET status = 'applied' WHERE id = ?").run(current.lastChange);
      if (reviewId) {
        const item = review(reviewId);
        if (item.mapId !== mapId || item.baseVersion !== baseVersion || item.status !== "pending") throw new Error("Review no longer pending.");
      } else {
        db.prepare("INSERT INTO reviews(id,mapId,baseVersion,createdAt) VALUES(?,?,?,?)").run(id, mapId, baseVersion, new Date().toISOString());
      }
      db.prepare(`UPDATE reviews SET status = 'prepared', selected = ?, action = ?, revision = ?, hash = ?,
        beforeJson = ?, afterJson = ? WHERE id = ?`).run(selection, action, current.revision + 1, hash, current.raw, text, id);
    });
    return finish(id);
  }

  function finish(id, expectedJson) {
    return transaction((db) => {
      const record = db.prepare("SELECT * FROM reviews WHERE id = ? AND status = 'prepared'").get(id);
      if (!record) throw new Error("Change is no longer pending.");
      const { mapId, baseVersion, afterJson, revision, hash } = record;
      const current = requireCurrent(mapId, baseVersion);
      if (digest(afterJson) !== hash || (expectedJson !== undefined && expectedJson !== afterJson)) throw new Error("Recovery copy mismatch.");
      writeAtomic(current.path, afterJson);
      const written = read(mapId);
      if (written.version !== versionOf(revision, hash)) throw new Error("Read-back failed. Inspect the file and recovery copy before continuing.");
      db.prepare("UPDATE reviews SET status = 'applied' WHERE id = ?").run(id);
      return written;
    });
  }

  function previous(map) {
    if (!map.lastChange) throw new Error("No matching recovery copy for this version.");
    return database().prepare("SELECT beforeJson FROM reviews WHERE id = ?").get(map.lastChange).beforeJson;
  }

  return { list, read, create, requireCurrent, propose, review, queue, reject, commit, finish, previous, close: () => connection?.close() };
}
