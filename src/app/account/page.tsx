import type { Metadata } from "next";
import { Suspense } from "react";

import { AccountDashboard } from "@/components/account/account-dashboard";

export const metadata: Metadata = {
  title: "Your account",
  description: "Your plan, today's usage, processing history and account settings.",
  robots: { index: false },
};

export default function AccountPage() {
  return (
    <Suspense fallback={<div className="container-page pt-24 text-center text-slate-500">Loading your account…</div>}>
      <AccountDashboard />
    </Suspense>
  );
}
