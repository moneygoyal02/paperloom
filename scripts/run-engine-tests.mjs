// Runs the engine's pytest suite with the engine's own interpreter: `npm run test:engine`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const engineDir = join(dirname(fileURLToPath(import.meta.url)), "..", "engine");
const python = join(engineDir, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
if (!existsSync(python)) {
  console.error("The engine environment is missing. Run `npm run setup:engine` first.");
  process.exit(1);
}
const result = spawnSync(python, ["-m", "pytest", "tests", "-q", ...process.argv.slice(2)], { cwd: engineDir, stdio: "inherit" });
process.exit(result.status ?? 1);
