import type { Metadata } from "next";
import { Suspense } from "react";

import { ForgotPasswordForm } from "@/components/auth/auth-forms";

export const metadata: Metadata = {
  title: "Reset your password",
  description: "Request a link to choose a new password.",
  robots: { index: false },
};

export default function Page() {
  return (
    <Suspense fallback={<div className="container-page flex justify-center pt-16"><div className="h-96 w-full max-w-md animate-pulse rounded-3xl bg-white shadow-card" /></div>}>
      <ForgotPasswordForm />
    </Suspense>
  );
}
