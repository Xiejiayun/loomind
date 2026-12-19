import { readdir, readFile } from "node:fs/promises";

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inTrigger = false;
  for (const rawLine of sql.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("--")) continue;
    current = current ? `${current}\n${rawLine}` : rawLine;
    if (/^CREATE\s+TRIGGER\b/i.test(current.trim())) inTrigger = true;
    if (inTrigger) {
      if (/\bEND\s*;\s*$/i.test(line)) {
        statements.push(current.trim().replace(/;$/, ""));
        current = "";
        inTrigger = false;
      }
    } else if (line.endsWith(";")) {
      statements.push(current.trim().replace(/;$/, ""));
      current = "";
    }
  }
  if (current.trim()) statements.push(current.trim().replace(/;$/, ""));
  return statements;
}

export async function applyMigrations(db: Pick<D1Database, "prepare" | "batch">, from = 1, through = Infinity) {
  const directory = new URL("../../migrations/", import.meta.url);
  const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    const version = Number.parseInt(name, 10);
    if (version < from || version > through) continue;
    const sql = await readFile(new URL(name, directory), "utf8");
    const statements = splitSqlStatements(sql).map((statement) => db.prepare(statement));
    if (statements.length) await db.batch(statements);
  }
}
