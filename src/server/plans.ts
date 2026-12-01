/** Resolves the plan and limits that apply to a request. */
import { DEFAULT_PLANS, isPlanId, planFeatures, type PlanDefinition, type PlanId, type PlanLimits, type PublicLimits } from "@/lib/plans";
import type { ToolDefinition } from "@/lib/tools/types";

import { capabilities, getConfig } from "./config";
import { countJobsSince, findMembership, findUserById, type Owner, type UserRow } from "./db/records";

const globalStore = globalThis as unknown as { __paperloomPlans?: Record<PlanId, PlanDefinition> };

/**
 * Plans with the overrides from PLAN_OVERRIDES applied. Example:
 *   PLAN_OVERRIDES={"free":{"limits":{"dailyTasks":10}},"pro":{"priceMonthly":9,"limits":{"maxFileMb":2000}}}
 */
export function getPlans(): Record<PlanId, PlanDefinition> {
  if (globalStore.__paperloomPlans) {
    return globalStore.__paperloomPlans;
  }
  const plans = structuredClone(DEFAULT_PLANS);
  const raw = process.env.PLAN_OVERRIDES;
  if (raw) {
    let overrides: Record<string, unknown>;
    try {
      overrides = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new Error("PLAN_OVERRIDES is not valid JSON.");
    }
    for (const [planId, value] of Object.entries(overrides)) {
      if (!isPlanId(planId) || typeof value !== "object" || value === null) {
        throw new Error(`PLAN_OVERRIDES: unknown plan “${planId}”.`);
      }
      const override = value as Partial<PlanDefinition> & { limits?: Partial<PlanLimits> };
      const target = plans[planId];
      for (const key of ["name", "summary", "priceMonthly", "priceYearly", "features"] as const) {
        if (override[key] !== undefined) {
          (target as unknown as Record<string, unknown>)[key] = override[key];
        }
      }
      for (const [limit, limitValue] of Object.entries(override.limits ?? {})) {
        if (!(limit in target.limits)) {
          throw new Error(`PLAN_OVERRIDES: unknown limit “${limit}”.`);
        }
        (target.limits as unknown as Record<string, unknown>)[limit] = limitValue;
      }
    }
  }
  // Feature bullets follow the limits unless an override spelled them out.
  const overridden = raw ? (JSON.parse(raw) as Record<string, { features?: unknown }>) : {};
  for (const plan of Object.values(plans)) {
    if (!Array.isArray(overridden[plan.id]?.features)) {
      plan.features = planFeatures(plan.id, plan.limits);
    }
  }
  globalStore.__paperloomPlans = plans;
  return plans;
}

/** A user's effective plan: their own, or their team owner's when they are a team member. */
export function effectivePlan(user: UserRow | null): PlanId {
  if (!user) {
    return "guest";
  }
  const membership = findMembership(user.id);
  if (membership) {
    const owner = findUserById(membership.owner_id);
    if (owner && owner.plan === "business") {
      return "business";
    }
  }
  return user.plan;
}

export function limitsFor(plan: PlanId): PlanLimits {
  return getPlans()[plan].limits;
}

export function startOfUtcDay(now = Date.now()): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function maxFileBytes(plan: PlanId, tool: Pick<ToolDefinition, "sizeClass">): number {
  const limits = limitsFor(plan);
  return (tool.sizeClass === "office" ? limits.maxOfficeFileMb : limits.maxFileMb) * 1024 * 1024;
}

export function maxFilesFor(plan: PlanId, tool: Pick<ToolDefinition, "batch" | "maxFiles" | "minFiles">): number {
  const limits = limitsFor(plan);
  const planLimit = tool.batch ? limits.maxBatchFiles : limits.maxFilesPerTask;
  // A tool that needs two files (compare) always gets its two files.
  return Math.max(tool.minFiles, Math.min(tool.maxFiles, planLimit));
}

export function publicLimits(plan: PlanId, owner: Owner, ip: string | null): PublicLimits {
  const config = getConfig();
  const definition = getPlans()[plan];
  return {
    plan,
    planName: definition.name,
    maxFileMb: definition.limits.maxFileMb,
    maxOfficeFileMb: definition.limits.maxOfficeFileMb,
    maxFilesPerTask: definition.limits.maxFilesPerTask,
    maxBatchFiles: definition.limits.maxBatchFiles,
    dailyTasks: definition.limits.dailyTasks,
    usedToday: countJobsSince(owner, ip, startOfUtcDay()),
    retentionMinutes: config.retentionMinutes,
    proOnlyTools: config.proOnlyTools,
    capabilities: capabilities(config),
  };
}
