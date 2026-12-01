// Creates the processing engine's private Python environment: `npm run setup:engine`.
// Needs Python 3.11 or newer on the PATH. Nothing is installed outside engine/.venv.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const engineDir = join(dirname(fileURLToPath(import.meta.url)), "..", "engine");
const isWindows = process.platform === "win32";
const venvPython = join(engineDir, ".venv", isWindows ? "Scripts/python.exe" : "bin/python");

function run(command, args) {
  const result = spawnSync(command, args, { cwd: engineDir, stdio: "inherit" });
  return result.status === 0;
}

if (!existsSync(venvPython)) {
  const candidates = isWindows ? ["python", "py"] : ["python3", "python"];
  const created = candidates.some((candidate) => run(candidate, ["-m", "venv", ".venv"]));
  if (!created) {
    console.error("Could not create the virtual environment. Install Python 3.11+ and make sure it is on the PATH.");
    process.exit(1);
  }
}
if (!run(venvPython, ["-m", "pip", "install", "--upgrade", "pip", "--quiet"]) || !run(venvPython, ["-m", "pip", "install", "-r", "requirements.txt"])) {
  console.error("Installing the engine's Python packages failed.");
  process.exit(1);
}
console.log("\nThe processing engine is ready (engine/.venv).");
