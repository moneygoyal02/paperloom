import type { Metadata } from "next";
import { Suspense } from "react";

import { RegisterForm } from "@/components/auth/auth-forms";

export const metadata: Metadata = {
  title: "Create a free account",
  description: "Create a free account for higher limits and a processing history.",
  robots: { index: false },
};

export default function Page() {
  return (
    <Suspense fallback={<div className="container-page flex justify-center pt-16"><div className="h-96 w-full max-w-md animate-pulse rounded-3xl bg-white shadow-card" /></div>}>
      <RegisterForm />
    </Suspense>
  );
}
