/**
 * Plans and their limits. This file holds the defaults; every value can be overridden
 * without touching code through the PLAN_OVERRIDES environment variable (see
 * src/server/plans.ts and docs/04-deployment.md).
 */

export type PlanId = "guest" | "free" | "pro" | "business";

export interface PlanLimits {
  /** Largest single upload, in megabytes. */
  maxFileMb: number;
  /** Largest upload for Office and HTML conversions, which cost more to process. */
  maxOfficeFileMb: number;
  /** Files accepted by tools that combine their inputs (merge, images to PDF, organize). */
  maxFilesPerTask: number;
  /** Files accepted by tools that process each file independently (batch processing). */
  maxBatchFiles: number;
  /** Tasks allowed per calendar day (UTC). */
  dailyTasks: number;
  /** Higher numbers are served first when the queue is busy. */
  priority: number;
  apiAccess: boolean;
  teamSeats: number;
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  summary: string;
  /** Display prices per month in the configured currency; null hides the price. */
  priceMonthly: number | null;
  priceYearly: number | null;
  limits: PlanLimits;
  features: string[];
}

export const DEFAULT_PLANS: Record<PlanId, PlanDefinition> = {
  guest: {
    id: "guest",
    name: "Guest",
    summary: "No account needed.",
    priceMonthly: 0,
    priceYearly: 0,
    limits: { maxFileMb: 50, maxOfficeFileMb: 15, maxFilesPerTask: 10, maxBatchFiles: 2, dailyTasks: 15, priority: 0, apiAccess: false, teamSeats: 0 },
    features: [],
  },
  free: {
    id: "free",
    name: "Free",
    summary: "For occasional use.",
    priceMonthly: 0,
    priceYearly: 0,
    limits: { maxFileMb: 100, maxOfficeFileMb: 25, maxFilesPerTask: 25, maxBatchFiles: 3, dailyTasks: 40, priority: 0, apiAccess: false, teamSeats: 0 },
    features: [],
  },
  pro: {
    id: "pro",
    name: "Pro",
    summary: "For people who work with PDFs every day.",
    priceMonthly: 7,
    priceYearly: 60,
    limits: { maxFileMb: 1000, maxOfficeFileMb: 200, maxFilesPerTask: 200, maxBatchFiles: 50, dailyTasks: 1000, priority: 5, apiAccess: false, teamSeats: 0 },
    features: [],
  },
  business: {
    id: "business",
    name: "Business",
    summary: "For teams and automated workflows.",
    priceMonthly: 24,
    priceYearly: 228,
    limits: { maxFileMb: 2000, maxOfficeFileMb: 500, maxFilesPerTask: 500, maxBatchFiles: 200, dailyTasks: 10000, priority: 10, apiAccess: true, teamSeats: 10 },
    features: [],
  },
};

export function formatMegabytes(megabytes: number): string {
  return megabytes >= 1000 ? `${(megabytes / 1000).toLocaleString("en", { maximumFractionDigits: 1 })} GB` : `${megabytes} MB`;
}

/** The bullet points shown for a plan, written from its actual limits. */
export function planFeatures(id: PlanId, limits: PlanLimits): string[] {
  const features: string[] = [];
  features.push(id === "pro" ? "Everything in Free" : id === "business" ? "Everything in Pro" : "All 46 PDF tools");
  features.push(`Files up to ${formatMegabytes(limits.maxFileMb)}`);
  features.push(`${limits.dailyTasks.toLocaleString("en")} tasks per day`);
  if (id !== "guest" && id !== "free") {
    features.push(`Batch processing: ${limits.maxBatchFiles} files at once`);
  }
  if (id === "free") {
    features.push("Processing history");
  }
  if (limits.apiAccess) {
    features.push("REST API access with API keys");
  }
  if (limits.teamSeats > 0) {
    features.push(`Team of up to ${limits.teamSeats} members on one bill`);
  }
  features.push(limits.priority >= 10 ? "Highest queue priority" : limits.priority > 0 ? "Priority processing" : "Standard queue priority");
  return features;
}

for (const plan of Object.values(DEFAULT_PLANS)) {
  plan.features = planFeatures(plan.id, plan.limits);
}

export const PLAN_ORDER: PlanId[] = ["guest", "free", "pro", "business"];

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_ORDER as string[]).includes(value);
}

/** The next plan up, used in "upgrade to lift this limit" messages. */
export function nextPlan(plan: PlanId): PlanId | null {
  const index = PLAN_ORDER.indexOf(plan);
  return index >= 0 && index < PLAN_ORDER.length - 1 ? PLAN_ORDER[index + 1] : null;
}

/** What the browser needs to know about the current visitor's limits. */
export interface PublicLimits {
  plan: PlanId;
  planName: string;
  maxFileMb: number;
  maxOfficeFileMb: number;
  maxFilesPerTask: number;
  maxBatchFiles: number;
  dailyTasks: number;
  usedToday: number;
  retentionMinutes: number;
  proOnlyTools: string[];
  capabilities: { libreoffice: boolean; ghostscript: boolean; chromium: boolean; ocr: boolean };
}
