/** Loads .env and .env.local for command line scripts (Next.js does this itself for the web server). */
import { existsSync } from "node:fs";
import path from "node:path";

for (const name of [".env.local", ".env"]) {
  const file = path.join(process.cwd(), name);
  if (existsSync(file)) {
    process.loadEnvFile(file);
  }
}
