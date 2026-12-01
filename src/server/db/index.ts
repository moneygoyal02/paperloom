/**
 * SQLite connection and migrations.
 *
 * better-sqlite3 is synchronous, which keeps queue claiming and quota checks
 * transactional without any locking code. All SQL lives in src/server/db so the
 * rest of the app never talks to the driver directly.
 */
import Database from "better-sqlite3";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { getConfig } from "../config";

export type Db = Database.Database;

const globalStore = globalThis as unknown as { __paperloomDb?: Db };

/** Apply every migration in db/migrations that has not been applied yet. Returns the ones it ran. */
export function migrate(db: Db, migrationsDir: string): string[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const applied = new Set((db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: string }>).map((row) => row.version));
  const files = readdirSync(migrationsDir)
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }
    const sql = readFileSync(path.join(migrationsDir, file), "utf8");
    db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(file, Date.now());
    })();
    ran.push(file);
  }
  return ran;
}

export function openDatabase(): Db {
  const config = getConfig();
  mkdirSync(path.dirname(config.databasePath), { recursive: true });
  const db = new Database(config.databasePath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db, path.join(path.dirname(config.engineDir), "db", "migrations"));
  return db;
}

export function getDb(): Db {
  if (!globalStore.__paperloomDb) {
    globalStore.__paperloomDb = openDatabase();
  }
  return globalStore.__paperloomDb;
}
