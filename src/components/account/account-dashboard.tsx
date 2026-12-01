"use client";

/** The account area: plan and usage, processing history, profile, security, API keys and team. */
import clsx from "clsx";
import { ArrowRight, ChevronLeft, ChevronRight, CreditCard, Gauge, History, KeyRound, RefreshCw, ShieldCheck, UserRound, Users } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { formatDateTime, formatRetention } from "@/lib/format";
import { formatMegabytes } from "@/lib/plans";

import { buttonClass } from "../button-class";
import { api, useSession, type SessionUser } from "../providers";
import type { JobView } from "../tool/use-job";
import { Alert, Badge, Button, ProgressBar, Spinner } from "../ui";
import { ApiKeysPanel, DeleteAccountPanel, Panel, ProfilePanel, SecurityPanel, TeamPanel } from "./account-settings";
import { JobList } from "./job-list";

const TABS = [
  { id: "overview", label: "Overview", icon: Gauge },
  { id: "history", label: "History", icon: History },
  { id: "profile", label: "Profile", icon: UserRound },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "api", label: "API keys", icon: KeyRound },
  { id: "team", label: "Team", icon: Users },
] as const;

type TabId = (typeof TABS)[number]["id"];

const PAGE_SIZE = 15;

interface JobPage {
  jobs: JobView[];
  total: number;
}

/** Loads one page of the caller's tasks and keeps "time left" labels fresh. */
function useJobs(limit: number, offset: number, enabled: boolean) {
  const [page, setPage] = useState<JobPage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const data = await api<JobPage>(`/api/jobs?limit=${limit}&offset=${offset}`);
      setPage(data);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The history could not be loaded.");
    }
    setNow(Date.now());
  }, [limit, offset]);

  useEffect(() => {
    if (enabled) {
      void load();
    }
  }, [enabled, load]);

  return { page, problem, load, now };
}

function planStatus(user: SessionUser): string {
  if (user.plan !== user.ownPlan) {
    return "Provided by your team.";
  }
  if (user.planSource === "stripe") {
    const period = user.planInterval === "year" ? "yearly" : "monthly";
    if (user.subscriptionStatus === "past_due") {
      return "The last payment failed. Update your payment method to keep the plan.";
    }
    return user.planRenewsAt ? `Billed ${period}. Current period ends ${formatDateTime(user.planRenewsAt)}.` : `Billed ${period}.`;
  }
  if (user.planSource === "manual") {
    return "Assigned by an administrator.";
  }
  return "No payment method needed.";
}

function OverviewTab({ user, onShowHistory }: { user: SessionUser; onShowHistory: () => void }) {
  const { limits, billing } = useSession();
  const query = useSearchParams();
  const { page, problem, load, now } = useJobs(5, 0, true);
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalProblem, setPortalProblem] = useState<string | null>(null);
  const paid = user.plan !== "free";
  const usage = limits.dailyTasks > 0 ? limits.usedToday / limits.dailyTasks : 0;

  const openPortal = async () => {
    setPortalBusy(true);
    setPortalProblem(null);
    try {
      const { url } = await api<{ url: string }>("/api/billing/portal", { method: "POST" });
      window.location.assign(url);
    } catch (error) {
      setPortalProblem(error instanceof Error ? error.message : "The billing page could not be opened.");
      setPortalBusy(false);
    }
  };

  const facts = [
    { label: "Largest file", value: formatMegabytes(limits.maxFileMb) },
    { label: "Office and HTML conversions", value: formatMegabytes(limits.maxOfficeFileMb) },
    { label: "Files per task", value: limits.maxFilesPerTask.toLocaleString("en") },
    { label: "Batch processing", value: `${limits.maxBatchFiles.toLocaleString("en")} files at once` },
    { label: "Files are deleted after", value: formatRetention(limits.retentionMinutes) },
  ];

  return (
    <div className="space-y-6">
      {query.get("billing") === "success" ? (
        <Alert tone="success" title="Thank you. Your payment went through.">
          The new plan appears here as soon as the payment provider confirms the subscription, usually within a few seconds. Reload the page if it still shows the old plan.
        </Alert>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="Your plan"
          actions={
            <span className="flex items-center gap-2">
              <Badge tone={paid ? "brand" : "slate"}>{limits.planName}</Badge>
            </span>
          }
        >
          <p className="text-sm leading-6 text-slate-600">{planStatus(user)}</p>
          {portalProblem ? (
            <Alert tone="error" className="mt-3">
              {portalProblem}
            </Alert>
          ) : null}
          <dl className="mt-4 divide-y divide-slate-100 text-sm">
            {facts.map((fact) => (
              <div key={fact.label} className="flex items-center justify-between gap-4 py-2">
                <dt className="text-slate-600">{fact.label}</dt>
                <dd className="text-right font-semibold tabular-nums text-slate-900">{fact.value}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-5 flex flex-wrap gap-2">
            {user.plan !== "business" ? (
              <Link href="/pricing" className={buttonClass("primary", "md")}>
                {paid ? "Compare plans" : "Upgrade"} <ArrowRight className="size-4" aria-hidden />
              </Link>
            ) : null}
            {user.planSource === "stripe" && billing.enabled && user.plan === user.ownPlan ? (
              <Button variant="secondary" onClick={openPortal} loading={portalBusy}>
                <CreditCard className="size-4" aria-hidden /> Manage subscription
              </Button>
            ) : null}
          </div>
        </Panel>

        <Panel title="Today's usage" description="The counter resets at midnight UTC.">
          <p className="text-4xl font-extrabold tabular-nums tracking-tight text-slate-950">
            {limits.usedToday.toLocaleString("en")}
            <span className="text-lg font-semibold text-slate-500"> of {limits.dailyTasks.toLocaleString("en")} tasks</span>
          </p>
          <div className="mt-4">
            <ProgressBar value={usage} tone={usage >= 1 ? "red" : "brand"} />
          </div>
          <p className="mt-3 text-sm leading-6 text-slate-600">
            {usage >= 1 ? "You have used every task included for today." : `${Math.max(0, limits.dailyTasks - limits.usedToday).toLocaleString("en")} tasks left today.`}
          </p>
          <Link href="/tools" className={buttonClass("secondary", "md", "mt-5")}>
            Open the tools
          </Link>
        </Panel>
      </div>

      <Panel
        title="Recent files"
        description="Results stay downloadable until they are deleted automatically."
        actions={
          <button type="button" onClick={onShowHistory} className="text-sm font-semibold text-brand-700 hover:underline">
            Full history
          </button>
        }
      >
        {problem ? <Alert tone="error">{problem}</Alert> : null}
        {page === null && !problem ? <Spinner className="size-5 text-slate-400" /> : null}
        {page && page.jobs.length === 0 ? <EmptyHistory /> : null}
        {page && page.jobs.length ? <JobList jobs={page.jobs} onChanged={load} now={now} /> : null}
      </Panel>
    </div>
  );
}

function EmptyHistory() {
  return (
    <div className="rounded-xl bg-slate-50 px-5 py-8 text-center">
      <p className="font-semibold text-slate-900">Nothing here yet</p>
      <p className="mt-1 text-sm text-slate-600">Every file you process while logged in shows up here.</p>
      <Link href="/tools" className={buttonClass("primary", "md", "mt-4")}>
        Choose a tool
      </Link>
    </div>
  );
}

function HistoryTab() {
  const [offset, setOffset] = useState(0);
  const { page, problem, load, now } = useJobs(PAGE_SIZE, offset, true);
  const total = page?.total ?? 0;
  const first = total === 0 ? 0 : offset + 1;
  const last = Math.min(total, offset + PAGE_SIZE);

  return (
    <Panel
      title="Processing history"
      description="Every task you ran while logged in. The files themselves are deleted automatically; the list stays."
      actions={
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          <RefreshCw className="size-4" aria-hidden /> Refresh
        </Button>
      }
    >
      {problem ? <Alert tone="error">{problem}</Alert> : null}
      {page === null && !problem ? <Spinner className="size-5 text-slate-400" /> : null}
      {page && page.jobs.length === 0 ? <EmptyHistory /> : null}
      {page && page.jobs.length ? (
        <>
          <JobList jobs={page.jobs} onChanged={load} now={now} />
          <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <p className="text-sm text-slate-600">
              {first}-{last} of {total.toLocaleString("en")}
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                <ChevronLeft className="size-4" aria-hidden /> Newer
              </Button>
              <Button variant="secondary" size="sm" disabled={last >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
                Older <ChevronRight className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </Panel>
  );
}

/** What a visitor without an account sees: an invitation to log in, and the files of this browser. */
function GuestView() {
  const { page, load, now } = useJobs(10, 0, true);
  return (
    <div className="container-page pt-10 sm:pt-14">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-card sm:p-10">
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-950">Your account</h1>
          <p className="mx-auto mt-3 max-w-md leading-7 text-slate-600">Log in to see your processing history, your plan and your settings. A free account takes less than a minute.</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/login?next=/account" className={buttonClass("primary", "md")}>
              Log in
            </Link>
            <Link href="/register?next=/account" className={buttonClass("secondary", "md")}>
              Create a free account
            </Link>
          </div>
        </div>
        {page && page.jobs.length ? (
          <Panel title="Recent files in this browser" description="Only this browser can see and download them.">
            <JobList jobs={page.jobs} onChanged={load} now={now} />
          </Panel>
        ) : null}
      </div>
    </div>
  );
}

export function AccountDashboard() {
  const { user, loading } = useSession();
  const router = useRouter();
  const query = useSearchParams();
  const requested = query.get("tab");
  const tab: TabId = TABS.some((candidate) => candidate.id === requested) ? (requested as TabId) : "overview";

  const select = useCallback(
    (id: TabId) => {
      router.replace(id === "overview" ? "/account" : `/account?tab=${id}`, { scroll: false });
    },
    [router],
  );

  if (loading) {
    return (
      <div className="container-page flex justify-center pt-24">
        <Spinner className="size-7 text-brand-600" />
      </div>
    );
  }
  if (!user) {
    return <GuestView />;
  }

  return (
    <div className="container-page pt-8 sm:pt-12">
      <div className="flex flex-wrap items-center gap-4">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-brand-100 text-2xl font-extrabold uppercase text-brand-800">{(user.name || user.email).slice(0, 1)}</span>
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-extrabold tracking-tight text-slate-950 sm:text-3xl">{user.name || "Your account"}</h1>
          <p className="truncate text-slate-600">{user.email}</p>
        </div>
      </div>

      <div className="mt-6 overflow-x-auto border-b border-slate-200" role="tablist" aria-label="Account sections">
        <div className="flex min-w-max gap-1">
          {TABS.map((candidate) => {
            const Icon = candidate.icon;
            const active = candidate.id === tab;
            return (
              <button
                key={candidate.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => select(candidate.id)}
                className={clsx(
                  "-mb-px inline-flex items-center gap-2 border-b-2 px-3.5 py-3 text-sm font-semibold transition",
                  active ? "border-brand-600 text-brand-700" : "border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900",
                )}
              >
                <Icon className="size-4" aria-hidden /> {candidate.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-6" role="tabpanel">
        {tab === "overview" ? <OverviewTab user={user} onShowHistory={() => select("history")} /> : null}
        {tab === "history" ? <HistoryTab /> : null}
        {tab === "profile" ? (
          <div className="space-y-6">
            <ProfilePanel key={`${user.email}:${user.name}`} user={user} />
            <DeleteAccountPanel user={user} />
          </div>
        ) : null}
        {tab === "security" ? <SecurityPanel /> : null}
        {tab === "api" ? <ApiKeysPanel /> : null}
        {tab === "team" ? <TeamPanel /> : null}
      </div>
    </div>
  );
}
