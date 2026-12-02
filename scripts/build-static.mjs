// Builds the static site: plain files in out/ for any static host, without a server.
//
//   npm run build:static
//
// Steps: check the committed engine files, export the site with Next.js, then harden the export
// (scripts/harden-static.ts: policy, lock-down, header files, build checks). The build fails if a
// tool that needs a server would be in it, or if an engine file is above its size limit.
//
// Next.js keeps the working files of an export in .next, where the build with a server lives too:
// after this script, `npm start` needs `npm run build` again (server.mjs refuses to start otherwise).
//
// To look at the result locally with the same headers a host would send: npm run serve:static
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const environment = {
  ...process.env,
  NEXT_PUBLIC_BUILD_TARGET: "static",
  // Next.js reports anonymous usage figures to its makers unless told not to.
  NEXT_TELEMETRY_DISABLED: "1",
};

function step(label, program, parameters) {
  console.log(`\n[build:static] ${label}`);
  const completed = spawnSync(program, parameters, { cwd: projectRoot, stdio: "inherit", env: environment, shell: process.platform === "win32" && program !== process.execPath });
  if (completed.status !== 0) {
    console.error(`[build:static] "${label}" failed.`);
    process.exit(completed.status ?? 1);
  }
}

step("PDF.js files", process.execPath, ["scripts/copy-pdf-worker.mjs"]);
step("engine files against their manifest and limits", process.execPath, ["scripts/build-engine.mjs", "--check"]);
if (!existsSync(join(projectRoot, "public", "check-samples", "manifest.json"))) {
  console.log("[build:static] note: public/check-samples is missing, so the engine check page of this build will have nothing to work on (npm run check:prepare copies it there).");
}
rmSync(join(projectRoot, "out"), { recursive: true, force: true });
step("export with Next.js", "npx", ["next", "build"]);
step("policy, lock-down, headers and build checks", "npx", ["tsx", "scripts/harden-static.ts"]);
console.log("[build:static] note: .next now holds the working files of this build. Before `npm start`, run `npm run build` again.");
