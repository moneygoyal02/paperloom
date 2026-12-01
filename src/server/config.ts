/**
 * Server configuration, read once from the environment.
 * Every variable is documented in .env.example and docs/04-deployment.md.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

function readInt(name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`${name} must be a number (got “${raw}”).`);
  }
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

function readBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function firstExisting(candidates: Array<string | undefined | null>): string | null {
  for (const candidate of candidates) {
    if (candidate && existsSync(/*turbopackIgnore: true*/ candidate)) {
      return candidate;
    }
  }
  return null;
}

function onPath(names: string[]): string | null {
  const directories = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const name of names) {
    for (const directory of directories) {
      for (const extension of extensions) {
        const candidate = path.join(/*turbopackIgnore: true*/ directory, name + extension);
        if (existsSync(/*turbopackIgnore: true*/ candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

/** Find a file below a directory (shallow search, used for the portable tools folder). */
function findBelow(root: string, fileName: string, depth = 4): string | null {
  if (!existsSync(/*turbopackIgnore: true*/ root)) {
    return null;
  }
  const queue: Array<{ directory: string; level: number }> = [{ directory: root, level: 0 }];
  while (queue.length) {
    const { directory, level } = queue.shift()!;
    let entries: string[] = [];
    try {
      entries = readdirSync(/*turbopackIgnore: true*/ directory);
    } catch {
      continue;
    }
    if (entries.includes(fileName)) {
      return path.join(/*turbopackIgnore: true*/ directory, fileName);
    }
    if (level < depth) {
      for (const entry of entries) {
        const full = path.join(/*turbopackIgnore: true*/ directory, entry);
        try {
          if (statSync(/*turbopackIgnore: true*/ full).isDirectory()) {
            queue.push({ directory: full, level: level + 1 });
          }
        } catch {
          // unreadable entry: skip
        }
      }
    }
  }
  return null;
}

export interface ExternalTools {
  python: string | null;
  soffice: string | null;
  ghostscript: string | null;
  chrome: string | null;
  tessdata: string | null;
}

export interface ServerConfig {
  appName: string;
  appUrl: string;
  isProduction: boolean;
  appSecret: string;
  dataDir: string;
  databasePath: string;
  storageDir: string;
  engineDir: string;
  retentionMinutes: number;
  /** Days a signed-in user's task history is kept (the files themselves follow retentionMinutes). */
  historyRetentionDays: number;
  /** How often expired files are looked for. */
  janitorIntervalSeconds: number;
  queueMode: "inline" | "external";
  workerConcurrency: number;
  jobTimeoutSeconds: number;
  trustProxy: boolean;
  /** Reverse proxies between clients and this server (used with trustProxy). */
  trustedProxyHops: number;
  allowRegistration: boolean;
  proOnlyTools: string[];
  rateLimits: { uploadsPerMinute: number; jobsPerMinute: number; authPerQuarterHour: number; apiPerMinute: number };
  mail: { url: string | null; from: string };
  stripe: {
    secretKey: string | null;
    webhookSecret: string | null;
    prices: Record<string, string | undefined>;
    currency: string;
  };
  chromeNoSandbox: boolean;
  tools: ExternalTools;
}

function detectTools(root: string): ExternalTools {
  const toolsDir = path.join(/*turbopackIgnore: true*/ root, "tools");
  const isWindows = process.platform === "win32";
  const venv = path.join(/*turbopackIgnore: true*/ root, "engine", ".venv");
  const python = firstExisting([
    process.env.PYTHON_PATH,
    path.join(/*turbopackIgnore: true*/ venv, isWindows ? "Scripts/python.exe" : "bin/python"),
    onPath(isWindows ? ["python", "py"] : ["python3", "python"]),
  ]);
  const soffice = firstExisting([
    process.env.SOFFICE_PATH,
    findBelow(path.join(/*turbopackIgnore: true*/ toolsDir, "libreoffice"), isWindows ? "soffice.exe" : "soffice"),
    onPath(["soffice", "libreoffice"]),
    "C:/Program Files/LibreOffice/program/soffice.exe",
    "/usr/bin/soffice",
    "/usr/lib/libreoffice/program/soffice",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
  ]);
  const ghostscript = firstExisting([
    process.env.GHOSTSCRIPT_PATH,
    findBelow(path.join(/*turbopackIgnore: true*/ toolsDir, "ghostscript"), isWindows ? "gswin64c.exe" : "gs", 2),
    onPath(isWindows ? ["gswin64c", "gs"] : ["gs"]),
  ]);
  const chrome = firstExisting([
    process.env.CHROME_PATH,
    onPath(["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
  ]);
  const tessdataCandidates = [process.env.TESSDATA_PREFIX, path.join(/*turbopackIgnore: true*/ toolsDir, "tessdata"), "/usr/share/tesseract-ocr/5/tessdata", "/usr/share/tessdata"];
  let tessdata: string | null = null;
  for (const candidate of tessdataCandidates) {
    if (candidate && existsSync(/*turbopackIgnore: true*/ candidate)) {
      try {
        if (readdirSync(/*turbopackIgnore: true*/ candidate).some((entry) => entry.endsWith(".traineddata"))) {
          tessdata = candidate;
          break;
        }
      } catch {
        // unreadable: skip
      }
    }
  }
  return { python, soffice, ghostscript, chrome, tessdata };
}

function load(): ServerConfig {
  const root = process.env.PAPERLOOM_ROOT ? path.resolve(/*turbopackIgnore: true*/ process.env.PAPERLOOM_ROOT) : process.cwd();
  const isProduction = process.env.NODE_ENV === "production";
  const dataDir = path.resolve(/*turbopackIgnore: true*/ root, process.env.DATA_DIR ?? "data");

  let appSecret = process.env.APP_SECRET ?? "";
  if (!appSecret) {
    if (isProduction && process.env.NEXT_PHASE !== "phase-production-build") {
      throw new Error("APP_SECRET is required in production. Generate one with: node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"");
    }
    appSecret = "development-only-secret-do-not-use-in-production";
  } else if (appSecret.length < 32) {
    throw new Error("APP_SECRET must be at least 32 characters long.");
  }

  const queueMode = process.env.QUEUE_MODE === "external" ? "external" : "inline";
  return {
    appName: process.env.NEXT_PUBLIC_APP_NAME || "Paperloom",
    appUrl: (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, ""),
    isProduction,
    appSecret,
    dataDir,
    databasePath: process.env.DATABASE_PATH ? path.resolve(/*turbopackIgnore: true*/ root, process.env.DATABASE_PATH) : path.join(/*turbopackIgnore: true*/ dataDir, "paperloom.db"),
    storageDir: path.join(/*turbopackIgnore: true*/ dataDir, "storage"),
    engineDir: path.join(/*turbopackIgnore: true*/ root, "engine"),
    retentionMinutes: readInt("FILE_RETENTION_MINUTES", 120, 1, 60 * 24 * 30),
    historyRetentionDays: readInt("HISTORY_RETENTION_DAYS", 90, 1, 3650),
    janitorIntervalSeconds: readInt("JANITOR_INTERVAL_SECONDS", 60, 5, 3600),
    queueMode,
    workerConcurrency: readInt("WORKER_CONCURRENCY", 2, 1, 64),
    jobTimeoutSeconds: readInt("JOB_TIMEOUT_SECONDS", 600, 10, 24 * 3600),
    trustProxy: readBool("TRUST_PROXY", false),
    trustedProxyHops: readInt("TRUSTED_PROXY_HOPS", 1, 1, 10),
    allowRegistration: readBool("ALLOW_REGISTRATION", true),
    proOnlyTools: (process.env.PRO_ONLY_TOOLS ?? "")
      .split(",")
      .map((slug) => slug.trim())
      .filter(Boolean),
    rateLimits: {
      uploadsPerMinute: readInt("RATE_LIMIT_UPLOADS_PER_MINUTE", 120, 1, 100000),
      jobsPerMinute: readInt("RATE_LIMIT_JOBS_PER_MINUTE", 30, 1, 100000),
      authPerQuarterHour: readInt("RATE_LIMIT_AUTH_PER_15_MINUTES", 20, 1, 100000),
      apiPerMinute: readInt("RATE_LIMIT_API_PER_MINUTE", 600, 1, 1000000),
    },
    mail: { url: process.env.SMTP_URL || null, from: process.env.MAIL_FROM || "Paperloom <no-reply@localhost>" },
    stripe: {
      secretKey: process.env.STRIPE_SECRET_KEY || null,
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || null,
      prices: {
        "pro:month": process.env.STRIPE_PRICE_PRO_MONTHLY,
        "pro:year": process.env.STRIPE_PRICE_PRO_YEARLY,
        "business:month": process.env.STRIPE_PRICE_BUSINESS_MONTHLY,
        "business:year": process.env.STRIPE_PRICE_BUSINESS_YEARLY,
      },
      currency: (process.env.BILLING_CURRENCY || "USD").toUpperCase(),
    },
    chromeNoSandbox: readBool("CHROME_NO_SANDBOX", false),
    tools: detectTools(root),
  };
}

const globalStore = globalThis as unknown as { __paperloomConfig?: ServerConfig };

export function getConfig(): ServerConfig {
  if (!globalStore.__paperloomConfig) {
    globalStore.__paperloomConfig = load();
  }
  return globalStore.__paperloomConfig;
}

export function billingEnabled(config = getConfig()): boolean {
  return Boolean(config.stripe.secretKey && config.stripe.webhookSecret && Object.values(config.stripe.prices).some(Boolean));
}

export function capabilities(config = getConfig()) {
  return {
    libreoffice: Boolean(config.tools.soffice),
    ghostscript: Boolean(config.tools.ghostscript),
    chromium: Boolean(config.tools.chrome),
    ocr: Boolean(config.tools.tessdata),
  };
}
