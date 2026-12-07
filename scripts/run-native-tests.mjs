// The tests of the engine as a native program: `npm run test:native [-- <arguments for pytest>]`.
//
// The engine that works in a visitor's browser is also built as a program for this computer;
// tests/native gives that program real jobs and looks at what it writes with other readers
// (MuPDF and qpdf, in the Python environment of the checks: npm run setup:checks).
//
// The program is built first, from the sources as they are (`cargo build --release --locked`
// in local-engine; nothing happens where it is up to date). PAPERLOOM_ENGINE_BIN names a program
// that is used as it is, and --no-build uses the one that was built last.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { nativeTests, projectRoot, requireChecksPython } from "./checks-python.mjs";

const passedOn = process.argv.slice(2).filter((argument) => argument !== "--no-build");
let python;
try {
  python = requireChecksPython();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const windows = process.platform === "win32";
const built = join(projectRoot, "local-engine", "target", "release", windows ? "paperloom-engine.exe" : "paperloom-engine");
if (!process.env.PAPERLOOM_ENGINE_BIN && !process.argv.includes("--no-build")) {
  console.log("[test:native] building the program of the engine");
  const build = spawnSync(process.env.CARGO || "cargo", ["build", "--release", "--locked"], { cwd: join(projectRoot, "local-engine"), stdio: "inherit" });
  if (build.error || build.status !== 0) {
    console.error(build.error ? "[test:native] cargo was not found: the Rust toolchain is needed to build the program of the engine (https://rustup.rs)." : "[test:native] the program of the engine could not be built.");
    process.exit(1);
  }
}
if (!existsSync(process.env.PAPERLOOM_ENGINE_BIN || built)) {
  console.error(`[test:native] there is no program of the engine at ${process.env.PAPERLOOM_ENGINE_BIN || built}.`);
  process.exit(1);
}

const result = spawnSync(python, ["-m", "pytest", "-q", ...passedOn], { cwd: nativeTests, stdio: "inherit" });
process.exit(result.status ?? 1);
