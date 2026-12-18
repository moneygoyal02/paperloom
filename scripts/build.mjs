// Builds the site: plain files in out/ for any static host. There is no other build.
//
//   npm run build
//
// Steps: copy the PDF.js files, check the committed engine files against their manifest and size
// limits, export the site with Next.js, then harden the export (scripts/harden-static.ts: the
// policy and the lock-down of every page, the header files for static hosts, and the checks a
// build has to pass - no address of another origin, no engine file fetched in advance, nothing
// that speaks to a server).
//
// What is read when the site is built, from the environment or from .env.local / .env
// (.env.example lists them): NEXT_PUBLIC_APP_NAME, NEXT_PUBLIC_OPERATOR_NAME,
// NEXT_PUBLIC_CONTACT_EMAIL and APP_URL - and ENGINE_CHECK_SAMPLES=1 for a build that holds the
// sample files of the engine check, as a host that builds the repository itself is told to make
// one for the checks on a real device (docs/04-deployment.md, section 2). Nothing is read when
// the site is served: it is files.
//
// To look at the result with the headers a host would send: npm run serve
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Next.js reads these files itself; the hardening step has to see the same values (the address
// of the site, which is the one address of another origin the built files may name).
for (const name of [".env.local", ".env"]) {
  const file = join(projectRoot, name);
  if (existsSync(file)) {
    process.loadEnvFile(file);
  }
}
const environment = {
  ...process.env,
  // Next.js reports anonymous usage figures to its makers unless told not to.
  NEXT_TELEMETRY_DISABLED: "1",
};

function step(label, program, parameters) {
  console.log(`\n[build] ${label}`);
  const completed = spawnSync(program, parameters, { cwd: projectRoot, stdio: "inherit", env: environment, shell: process.platform === "win32" && program !== process.execPath });
  if (completed.status !== 0) {
    console.error(`[build] "${label}" failed.`);
    process.exit(completed.status ?? 1);
  }
}

step("PDF.js files", process.execPath, ["scripts/copy-pdf-worker.mjs"]);
step("engine files against their manifest and limits", process.execPath, ["scripts/build-engine.mjs", "--check"]);
// The samples of the engine check are part of a build while public/check-samples/ exists. A host
// that builds the repository cannot run `npm run check:prepare` first; told with ENGINE_CHECK_SAMPLES=1,
// the build does it (a build with the samples is 23 MB larger, and for a preview, not for visitors).
const samplesAsked = environment.ENGINE_CHECK_SAMPLES ?? "";
if (samplesAsked === "1") {
  step("the samples of the engine check (ENGINE_CHECK_SAMPLES=1)", process.execPath, ["scripts/prepare-engine-check.mjs"]);
} else if (samplesAsked !== "") {
  console.error(`[build] ENGINE_CHECK_SAMPLES is "${samplesAsked}"; it is 1 for a build with the samples of the engine check, or not set.`);
  process.exit(1);
}
if (!existsSync(join(projectRoot, "public", "check-samples", "manifest.json"))) {
  console.log("[build] note: public/check-samples is missing, so the engine check page of this build will have nothing to work on (npm run check:prepare copies it there, or ENGINE_CHECK_SAMPLES=1 makes the build do it).");
}
rmSync(join(projectRoot, "out"), { recursive: true, force: true });
step("export with Next.js", "npx", ["next", "build"]);
step("policy, lock-down, headers and build checks", "npx", ["tsx", "scripts/harden-static.ts"]);
