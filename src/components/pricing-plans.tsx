"use client";

import clsx from "clsx";
import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import type { PlanDefinition, PlanId } from "@/lib/plans";

import { api, useSession } from "./providers";
import { Alert, Button } from "./ui";

interface PricingProps {
  plans: PlanDefinition[];
  currency: string;
  billingEnabled: boolean;
  /** Plan and period combinations that can actually be bought, e.g. "pro:month". */
  purchasable: string[];
}

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: amount % 1 === 0 ? 0 : 2 }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

export function PricingPlans({ plans, currency, billingEnabled, purchasable }: PricingProps) {
  const { user } = useSession();
  const router = useRouter();
  const [yearly, setYearly] = useState(true);
  const [working, setWorking] = useState<PlanId | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const interval = yearly ? "year" : "month";

  const choose = async (plan: PlanDefinition) => {
    setProblem(null);
    if (plan.id === "free") {
      router.push(user ? "/account" : "/register");
      return;
    }
    if (!user) {
      router.push(`/register?next=${encodeURIComponent("/pricing")}`);
      return;
    }
    setWorking(plan.id);
    try {
      const { url } = await api<{ url: string }>("/api/billing/checkout", { body: { plan: plan.id, interval } });
      window.location.assign(url);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The payment page could not be opened.");
      setWorking(null);
    }
  };

  return (
    <div>
      <div className="flex justify-center">
        <div className="inline-flex rounded-full bg-white p-1 shadow-card ring-1 ring-slate-200" role="tablist" aria-label="Billing period">
          {[
            { value: false, label: "Monthly" },
            { value: true, label: "Yearly" },
          ].map((option) => (
            <button key={option.label} type="button" role="tab" aria-selected={yearly === option.value} onClick={() => setYearly(option.value)} className={clsx("rounded-full px-5 py-2 text-sm font-semibold transition", yearly === option.value ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900")}>
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {!billingEnabled ? (
        <Alert tone="info" className="mx-auto mt-6 max-w-2xl" title="Online payments are not enabled on this server">
          Paid plans cannot be bought here yet. The site administrator can enable billing, or assign a plan to your account directly.
        </Alert>
      ) : null}
      {problem ? (
        <Alert tone="error" className="mx-auto mt-6 max-w-2xl" onClose={() => setProblem(null)}>
          {problem}
        </Alert>
      ) : null}

      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        {plans.map((plan) => {
          const highlighted = plan.id === "pro";
          const current = user?.plan === plan.id;
          const price = yearly ? plan.priceYearly : plan.priceMonthly;
          const perMonth = price === null ? null : yearly ? price / 12 : price;
          const canBuy = plan.id === "free" || (billingEnabled && purchasable.includes(`${plan.id}:${interval}`));
          return (
            <div key={plan.id} className={clsx("relative flex flex-col rounded-3xl border bg-white p-7 shadow-card", highlighted ? "border-brand-500 ring-2 ring-brand-500" : "border-slate-200")}>
              {highlighted ? <span className="absolute -top-3 left-7 rounded-full bg-brand-600 px-3 py-1 text-xs font-bold uppercase tracking-wide text-white">Most popular</span> : null}
              <h2 className="text-xl font-bold text-slate-950">{plan.name}</h2>
              <p className="mt-1 text-sm text-slate-600">{plan.summary}</p>
              <p className="mt-5 flex items-baseline gap-1.5">
                <span className="text-4xl font-extrabold tracking-tight text-slate-950">{perMonth === null ? "Custom" : perMonth === 0 ? "Free" : formatMoney(perMonth, currency)}</span>
                {perMonth ? <span className="text-sm text-slate-500">/ month</span> : null}
              </p>
              <p className="mt-1 min-h-5 text-xs text-slate-500">{price && yearly ? `${formatMoney(price, currency)} billed once a year` : price ? "Billed monthly" : " "}</p>
              <Button variant={highlighted ? "primary" : "secondary"} size="lg" className="mt-6 w-full" loading={working === plan.id} disabled={current || !canBuy} onClick={() => choose(plan)} data-testid={`choose-${plan.id}`}>
                {current ? "Your current plan" : plan.id === "free" ? (user ? "Go to your account" : "Start for free") : canBuy ? `Get ${plan.name}` : "Not available yet"}
              </Button>
              <ul className="mt-6 space-y-2.5">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex items-start gap-2.5 text-sm text-slate-700">
                    <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
                    {feature}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}
