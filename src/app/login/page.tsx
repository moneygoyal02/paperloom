import type { Metadata } from "next";
import { Suspense } from "react";

import { LoginForm } from "@/components/auth/auth-forms";

export const metadata: Metadata = {
  title: "Log in",
  description: "Log in to see your processing history and use your plan's limits.",
  robots: { index: false },
};

export default function Page() {
  return (
    <Suspense fallback={<div className="container-page flex justify-center pt-16"><div className="h-96 w-full max-w-md animate-pulse rounded-3xl bg-white shadow-card" /></div>}>
      <LoginForm />
    </Suspense>
  );
}
