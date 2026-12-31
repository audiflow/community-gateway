import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/**
 * Just enough of D1 over Node's built-in SQLite to run the repositories' real SQL against
 * the real migrations. D1 is SQLite with foreign keys on, so this catches schema and
 * query mistakes without Miniflare.
 */
export function sqliteD1(): { db: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  const dir = join(import.meta.dirname, "..", "migrations");
  for (const name of readdirSync(dir).sort()) sqlite.exec(readFileSync(join(dir, name), "utf8"));

  const prepare = (query: string) => {
    let values: SQLInputValue[] = [];
    const statement = {
      bind(...args: SQLInputValue[]) {
        values = args;
        return statement;
      },
      async run() {
        const result = sqlite.prepare(query).run(...values);
        return { success: true, meta: { changes: Number(result.changes) }, results: [] };
      },
      async all() {
        return { success: true, meta: {}, results: sqlite.prepare(query).all(...values) };
      },
      async first() {
        return sqlite.prepare(query).get(...values) ?? null;
      },
    };
    return statement;
  };
  const db = {
    prepare,
    async batch(statements: { run(): Promise<unknown> }[]) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
  };
  // Only the methods the repositories call exist; the cast is limited to tests.
  return { db: db as unknown as D1Database, sqlite };
}
