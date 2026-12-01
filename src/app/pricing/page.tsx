import { Check, Minus } from "lucide-react";
import type { Metadata } from "next";

import { Faq } from "@/components/faq";
import { PricingPlans } from "@/components/pricing-plans";
import { formatRetention } from "@/lib/format";
import { formatMegabytes, type PlanDefinition, type PlanLimits } from "@/lib/plans";
import { availablePrices } from "@/server/billing";
import { billingEnabled, getConfig } from "@/server/config";
import { getPlans } from "@/server/plans";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Free for occasional use. Pro and Business plans add larger files, more tasks per day, batch processing, priority and API access.",
};

// Plans, prices and the billing switch come from the server's configuration at request time.
export const dynamic = "force-dynamic";

const megabytes = formatMegabytes;

const ROWS: Array<{ label: string; value: (limits: PlanLimits) => string | boolean }> = [
  { label: "Maximum file size", value: (limits) => megabytes(limits.maxFileMb) },
  { label: "Office and HTML conversions", value: (limits) => megabytes(limits.maxOfficeFileMb) },
  { label: "Files per task (merge, images to PDF)", value: (limits) => limits.maxFilesPerTask.toLocaleString("en") },
  { label: "Batch processing (files at once)", value: (limits) => limits.maxBatchFiles.toLocaleString("en") },
  { label: "Tasks per day", value: (limits) => limits.dailyTasks.toLocaleString("en") },
  { label: "Priority in the queue", value: (limits) => (limits.priority >= 10 ? "Highest" : limits.priority > 0 ? "High" : "Standard") },
  { label: "REST API access", value: (limits) => limits.apiAccess },
  { label: "Team members on one bill", value: (limits) => (limits.teamSeats > 0 ? String(limits.teamSeats) : false) },
];

export default function PricingPage() {
  const config = getConfig();
  const all = getPlans();
  const plans: PlanDefinition[] = [all.free, all.pro, all.business];
  const enabled = billingEnabled(config);
  const purchasable = enabled ? availablePrices().map((price) => `${price.plan}:${price.interval}`) : [];
  const columns: PlanDefinition[] = [all.guest, ...plans];

  const faq = [
    { question: "Can I use the tools without paying?", answer: `Yes. Every tool works without an account. Guests get ${all.guest.limits.dailyTasks} tasks per day with files up to ${megabytes(all.guest.limits.maxFileMb)}; a free account raises that to ${all.free.limits.dailyTasks} tasks and ${megabytes(all.free.limits.maxFileMb)}.` },
    { question: "How long are my files kept?", answer: `On every plan, uploads and results are deleted automatically after ${formatRetention(config.retentionMinutes)}. You can delete them sooner from the result screen.` },
    { question: "How does the Business team work?", answer: `The owner of a Business plan can add up to ${all.business.limits.teamSeats} existing accounts as team members. Members get the Business limits; one subscription covers everyone.` },
    { question: "How do I cancel?", answer: "From your account page, open “Manage subscription”. You keep the paid plan until the end of the period you have paid for, then the account returns to Free." },
  ];

  return (
    <div className="container-page pt-10 sm:pt-14">
      <div className="mx-auto max-w-2xl text-center">
        <h1 className="text-4xl font-extrabold tracking-tight text-slate-950 sm:text-5xl">Simple plans for every workload</h1>
        <p className="mt-4 text-lg leading-8 text-slate-600">Start for free. Upgrade when you need larger files, more tasks or automation.</p>
      </div>
      <div className="mt-10">
        <PricingPlans plans={plans} currency={config.stripe.currency} billingEnabled={enabled} purchasable={purchasable} />
      </div>

      <section className="mt-20" aria-labelledby="compare-heading">
        <h2 id="compare-heading" className="text-center text-2xl font-bold tracking-tight text-slate-950">
          Compare the limits
        </h2>
        <div className="mt-6 overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-card">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className="px-5 py-3.5 font-semibold text-slate-600">&nbsp;</th>
                {columns.map((plan) => (
                  <th key={plan.id} className="px-5 py-3.5 font-bold text-slate-900">
                    {plan.id === "guest" ? "No account" : plan.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <th scope="row" className="px-5 py-3 font-medium text-slate-700">
                  All 46 PDF tools
                </th>
                {columns.map((plan) => (
                  <td key={plan.id} className="px-5 py-3">
                    <Check className="size-4 text-emerald-600" aria-label="Included" />
                  </td>
                ))}
              </tr>
              {ROWS.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="px-5 py-3 font-medium text-slate-700">
                    {row.label}
                  </th>
                  {columns.map((plan) => {
                    const value = row.value(plan.limits);
                    return (
                      <td key={plan.id} className="px-5 py-3 tabular-nums text-slate-800">
                        {value === true ? <Check className="size-4 text-emerald-600" aria-label="Included" /> : value === false ? <Minus className="size-4 text-slate-300" aria-label="Not included" /> : value}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <th scope="row" className="px-5 py-3 font-medium text-slate-700">
                  Processing history
                </th>
                {columns.map((plan) => (
                  <td key={plan.id} className="px-5 py-3">
                    {plan.id === "guest" ? <Minus className="size-4 text-slate-300" aria-label="Not included" /> : <Check className="size-4 text-emerald-600" aria-label="Included" />}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="mx-auto mt-20 max-w-3xl" aria-labelledby="pricing-faq-heading">
        <h2 id="pricing-faq-heading" className="text-center text-2xl font-bold tracking-tight text-slate-950">
          Questions about plans
        </h2>
        <div className="mt-6">
          <Faq items={faq} />
        </div>
      </section>
    </div>
  );
}
