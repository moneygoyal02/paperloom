// Where the Python of the checks is, and what the tests ask of it.
//
// Python is no part of the site: nothing of it is in the build, and the site never runs it. People
// who work on the site use it for the tests of the engine as a native program (tests/native), for
// the second opinions of the browser tests (tests/ui/*.py) and for making sample documents
// (scripts/make-*.py). `npm run setup:checks` puts its packages (tests/requirements.txt) into
// tests/.venv; nothing is installed outside that folder.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";

/** The folder the environment and its list of packages are in. */
export const checksFolder = join(projectRoot, "tests");
export const checksPython = join(checksFolder, ".venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python");
/** The tests of the engine as a native program; they also make the sample documents of the other tests. */
export const nativeTests = join(projectRoot, "tests", "native");

/** The Python of the checks, or an error that says how to get it. */
export function requireChecksPython() {
  if (!existsSync(checksPython)) {
    throw new Error("The Python environment of the checks is missing (tests/.venv). Run `npm run setup:checks` first.");
  }
  return checksPython;
}

/**
 * Write the generated sample documents - a report, a form, a scan, a protected file and some
 * thirty more - to a folder (tests/native/export_samples.py; nothing of them is checked in).
 */
export function exportSamples(folder, stdio = "pipe") {
  const made = spawnSync(requireChecksPython(), ["-m", "pytest", "export_samples.py", "-q"], { cwd: nativeTests, env: { ...process.env, SAMPLES_DIR: folder }, encoding: "utf8", stdio });
  if (made.status !== 0) {
    throw new Error(`The sample documents could not be made:\n${made.stdout ?? ""}\n${made.stderr ?? ""}`);
  }
}
