// Makes the Python environment of the checks: `npm run setup:checks`.
//
// Needs Python 3.11 or newer on the PATH. Nothing is installed outside tests/.venv. The site
// itself needs none of this: it is for the tests of the engine as a native program, for the
// browser tests and for making sample documents (tests/requirements.txt says what for).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { checksFolder, checksPython } from "./checks-python.mjs";

function run(command, parameters) {
  return spawnSync(command, parameters, { cwd: checksFolder, stdio: "inherit" }).status === 0;
}

if (!existsSync(checksPython)) {
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  if (!candidates.some((candidate) => run(candidate, ["-m", "venv", ".venv"]))) {
    console.error("The virtual environment could not be made. Install Python 3.11 or newer and make sure it is on the PATH.");
    process.exit(1);
  }
}
if (!run(checksPython, ["-m", "pip", "install", "--upgrade", "pip", "--quiet"]) || !run(checksPython, ["-m", "pip", "install", "-r", "requirements.txt"])) {
  console.error("The Python packages of the checks could not be installed.");
  process.exit(1);
}
console.log("\nThe Python environment of the checks is ready (tests/.venv).");
