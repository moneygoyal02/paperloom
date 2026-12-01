/** Runs the Python processing engine as an isolated, time-limited child process. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

import { getConfig } from "./config";

export interface EngineInput {
  path: string;
  name: string;
  kind: string;
  password?: string | null;
  role: "main" | "asset";
  key?: string | null;
}

export interface EngineOutput {
  file: string;
  name: string;
  mime: string;
  size: number;
  [extra: string]: unknown;
}

export interface EngineResult {
  outputs: EngineOutput[];
  stats: Record<string, unknown>;
  notes: string[];
}

export class EngineFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

interface RunOptions {
  onProgress?: (value: number, message: string | null) => void;
  timeoutMs: number;
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) {
    return;
  }
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
    } else {
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    child.kill("SIGKILL");
  }
}

/** Environment for the engine: only what it needs, never the app's secrets. */
function engineEnvironment(): NodeJS.ProcessEnv {
  const passThrough = [
    "PATH",
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ALLUSERSPROFILE",
    "PUBLIC",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "CommonProgramFiles",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "LANG",
    "LC_ALL",
    "FONTCONFIG_PATH",
    "XDG_CACHE_HOME",
  ];
  const environment: Record<string, string | undefined> = { PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1" };
  for (const name of passThrough) {
    if (process.env[name] !== undefined) {
      environment[name] = process.env[name];
    }
  }
  return environment as NodeJS.ProcessEnv;
}

export function engineEnv(): Record<string, unknown> {
  const config = getConfig();
  return {
    soffice: config.tools.soffice,
    ghostscript: config.tools.ghostscript,
    chrome: config.tools.chrome,
    tessdata: config.tools.tessdata,
    chromeNoSandbox: config.chromeNoSandbox,
    officeTimeout: Math.min(config.jobTimeoutSeconds, 300),
    ghostscriptTimeout: config.jobTimeoutSeconds,
  };
}

function runProcess(payload: Record<string, unknown>, options: RunOptions): Promise<Record<string, unknown>> {
  const config = getConfig();
  if (!config.tools.python) {
    return Promise.reject(new EngineFailure("ENGINE_UNAVAILABLE", "The processing engine is not installed on this server. Run “npm run setup:engine”."));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(config.tools.python as string, ["-m", "pdfengine"], {
      cwd: config.engineDir,
      env: engineEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32", // own process group, so the whole tree can be stopped
    });
    let final: Record<string, unknown> | null = null;
    let stderrTail = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, options.timeoutMs);

    const finish = (error: Error | null, value?: Record<string, unknown>) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve(value as Record<string, unknown>);
      }
    };

    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (!line.trim()) {
        return;
      }
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        if (message.event === "progress") {
          options.onProgress?.(Number(message.value) || 0, typeof message.message === "string" ? message.message : null);
        } else if (message.event === "log") {
          console.warn(`[engine] ${String(payload.tool ?? "")}: ${String(message.message ?? "")}`);
        } else if (message.event === "result" || message.event === "error") {
          final = message;
        }
      } catch {
        // Not a protocol line; ignore.
      }
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
    });
    child.on("error", (error) => finish(new EngineFailure("ENGINE_UNAVAILABLE", `The processing engine could not be started: ${error.message}`)));
    child.on("close", (code) => {
      if (timedOut) {
        finish(new EngineFailure("TIMEOUT", "This task took too long and was stopped. Try a smaller file or fewer pages."));
      } else if (final?.event === "result") {
        finish(null, final);
      } else if (final?.event === "error") {
        finish(new EngineFailure(String(final.code ?? "INTERNAL"), String(final.message ?? "Processing failed."), (final.detail as Record<string, unknown>) ?? {}));
      } else {
        console.error(`[engine] exited with code ${code} without a result. stderr tail:\n${stderrTail}`);
        finish(new EngineFailure("INTERNAL", "Something went wrong while processing this file. It may be damaged or use an unsupported feature."));
      }
    });
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(JSON.stringify(payload));
  });
}

export async function runEngineTool(
  job: { tool: string; inputs: EngineInput[]; options: Record<string, unknown>; outputDir: string; workDir: string },
  options: RunOptions,
): Promise<EngineResult> {
  const message = await runProcess({ action: "run", ...job, env: engineEnv() }, options);
  return {
    outputs: (message.outputs as EngineOutput[]) ?? [],
    stats: (message.stats as Record<string, unknown>) ?? {},
    notes: (message.notes as string[]) ?? [],
  };
}

export async function runEngineInspection(
  request: { inspect: string; inputs: EngineInput[]; options: Record<string, unknown>; outputDir: string },
  timeoutMs = 60_000,
): Promise<Record<string, unknown>> {
  const message = await runProcess({ action: "inspect", tool: "inspect", ...request, env: engineEnv() }, { timeoutMs });
  return (message.data as Record<string, unknown>) ?? {};
}
