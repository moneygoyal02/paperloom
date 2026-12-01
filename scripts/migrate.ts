/** Applies pending database migrations: `npm run db:migrate`. (The server also does this on start.) */
import "./env";

import { getConfig } from "../src/server/config";
import { getDb } from "../src/server/db";

const db = getDb();
const applied = db.prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version").all() as Array<{ version: string; applied_at: number }>;
console.info(`Database: ${getConfig().databasePath}`);
for (const row of applied) {
  console.info(`  ${row.version}  applied ${new Date(row.applied_at).toISOString()}`);
}
console.info(`${applied.length} migration(s) applied. The schema is up to date.`);
