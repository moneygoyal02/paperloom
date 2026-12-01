"use client";

/** Log in, sign up and password recovery forms. They talk to /api/auth/* and never fake success. */
import clsx from "clsx";
import { Check, Eye, EyeOff, MailCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { safeNextPath } from "@/lib/safe-next";
import { APP_NAME } from "@/lib/site";

import { buttonClass } from "../button-class";
import { LogoMark } from "../logo";
import { api, useSession } from "../providers";
import { Alert, Button } from "../ui";

function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="container-page flex justify-center pt-10 sm:pt-16">
      <div className="w-full max-w-md">
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-card sm:p-8">
          <LogoMark className="size-10" />
          <h1 className="mt-5 text-2xl font-extrabold tracking-tight text-slate-950">{title}</h1>
          {subtitle ? <p className="mt-2 text-sm leading-6 text-slate-600">{subtitle}</p> : null}
          <div className="mt-6">{children}</div>
        </div>
        {footer ? <div className="mt-5 text-center text-sm text-slate-600">{footer}</div> : null}
      </div>
    </div>
  );
}

function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="text-sm font-semibold text-slate-800">
          {label}
        </label>
        {hint ? <span className="text-xs text-slate-500">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

export function PasswordInput({ id, value, onChange, autoComplete, placeholder, autoFocus }: { id: string; value: string; onChange: (value: string) => void; autoComplete: string; placeholder?: string; autoFocus?: boolean }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        type={visible ? "text" : "password"}
        className="input pr-10"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        placeholder={placeholder}
        autoFocus={autoFocus}
        maxLength={200}
        required
      />
      <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? "Hide password" : "Show password"} className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-slate-500 hover:text-slate-800">
        {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

/** A rough strength estimate: length matters most, variety adds a little. The server enforces the real rule. */
export function passwordScore(password: string): number {
  if (password.length < 10) {
    return password.length === 0 ? 0 : 1;
  }
  let score = 2;
  if (password.length >= 14) {
    score += 1;
  }
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length;
  if (classes >= 3) {
    score += 1;
  }
  return Math.min(4, score);
}

export function PasswordStrength({ password }: { password: string }) {
  const score = passwordScore(password);
  const labels = ["", "Too short", "Acceptable", "Good", "Strong"];
  const colors = ["bg-slate-200", "bg-red-500", "bg-amber-500", "bg-lime-500", "bg-emerald-500"];
  return (
    <div className="mt-2" aria-live="polite">
      <div className="flex gap-1">
        {[1, 2, 3, 4].map((step) => (
          <span key={step} className={clsx("h-1 flex-1 rounded-full transition-colors", step <= score ? colors[score] : "bg-slate-200")} />
        ))}
      </div>
      <p className="mt-1.5 text-xs text-slate-500">{password ? `${labels[score]}. ` : ""}Use at least 10 characters. A few random words work well.</p>
    </div>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

export function LoginForm() {
  const { user, loading, refresh } = useSession();
  const router = useRouter();
  const query = useSearchParams();
  const next = safeNextPath(query.get("next"));
  const wasReset = query.get("reset") === "1";
  const emailId = useId();
  const passwordId = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Someone who is already signed in has nothing to do here.
  useEffect(() => {
    if (!loading && user && !busy) {
      router.replace(next);
    }
  }, [loading, user, busy, next, router]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/auth/login", { body: { email, password } });
      await refresh();
      router.replace(next);
      router.refresh();
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title={`Log in to ${APP_NAME}`}
      subtitle="Your processing history and higher limits are waiting."
      footer={
        <>
          New here?{" "}
          <Link href={next === "/account" ? "/register" : `/register?next=${encodeURIComponent(next)}`} className="font-semibold text-brand-700 hover:underline">
            Create a free account
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate={false}>
        {wasReset ? <Alert tone="success">Your password was changed. Log in with the new one.</Alert> : null}
        {problem ? <Alert tone="error">{problem}</Alert> : null}
        <Field label="E-mail address" htmlFor={emailId}>
          <input id={emailId} type="email" className="input" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" inputMode="email" autoFocus required maxLength={254} />
        </Field>
        <Field
          label="Password"
          htmlFor={passwordId}
          hint={
            <Link href="/forgot-password" className="font-medium text-brand-700 hover:underline">
              Forgot it?
            </Link>
          }
        >
          <PasswordInput id={passwordId} value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>
          Log in
        </Button>
      </form>
    </AuthShell>
  );
}

export function RegisterForm() {
  const { user, loading, refresh, registrationOpen } = useSession();
  const router = useRouter();
  const query = useSearchParams();
  const next = safeNextPath(query.get("next"));
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user && !busy) {
      router.replace(next);
    }
  }, [loading, user, busy, next, router]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 10) {
      setProblem("Choose a password of at least 10 characters.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/auth/register", { body: { name, email, password } });
      await refresh();
      router.replace(next);
      router.refresh();
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };

  const benefits = ["Higher daily limits and larger files", "Processing history with re-downloads", "No card needed"];

  return (
    <AuthShell
      title="Create your free account"
      subtitle="The tools work without one. An account adds history and higher limits."
      footer={
        <>
          Already have an account?{" "}
          <Link href={next === "/account" ? "/login" : `/login?next=${encodeURIComponent(next)}`} className="font-semibold text-brand-700 hover:underline">
            Log in
          </Link>
        </>
      }
    >
      {!loading && !registrationOpen ? (
        <Alert tone="warning" title="Sign-ups are closed">
          New accounts cannot be created on this server. Ask the administrator for an account, or keep using the tools without one.
        </Alert>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {problem ? <Alert tone="error">{problem}</Alert> : null}
          <Field label="Name" htmlFor={nameId} hint="Optional">
            <input id={nameId} type="text" className="input" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" maxLength={80} autoFocus />
          </Field>
          <Field label="E-mail address" htmlFor={emailId}>
            <input id={emailId} type="email" className="input" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" inputMode="email" required maxLength={254} />
          </Field>
          <Field label="Password" htmlFor={passwordId}>
            <PasswordInput id={passwordId} value={password} onChange={setPassword} autoComplete="new-password" />
            <PasswordStrength password={password} />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={busy}>
            Create account
          </Button>
          <ul className="space-y-1.5 pt-1">
            {benefits.map((benefit) => (
              <li key={benefit} className="flex items-center gap-2 text-sm text-slate-600">
                <Check className="size-4 shrink-0 text-emerald-600" aria-hidden /> {benefit}
              </li>
            ))}
          </ul>
          <p className="text-xs leading-5 text-slate-500">
            By creating an account you agree to the{" "}
            <Link href="/terms" className="underline underline-offset-2 hover:text-slate-700">
              terms of use
            </Link>{" "}
            and the{" "}
            <Link href="/privacy" className="underline underline-offset-2 hover:text-slate-700">
              privacy policy
            </Link>
            .
          </p>
        </form>
      )}
    </AuthShell>
  );
}

export function ForgotPasswordForm() {
  const emailId = useId();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/auth/forgot-password", { body: { email } });
      setSentTo(email);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <AuthShell
        title="Check your inbox"
        footer={
          <Link href="/login" className="font-semibold text-brand-700 hover:underline">
            Back to log in
          </Link>
        }
      >
        <div className="flex gap-3 rounded-2xl bg-emerald-50 p-4 text-sm leading-6 text-emerald-900">
          <MailCheck className="mt-0.5 size-5 shrink-0 text-emerald-600" aria-hidden />
          <p>
            If an account exists for <strong className="break-all">{sentTo}</strong>, a link to choose a new password is on its way. The link works once and expires after 60 minutes.
          </p>
        </div>
        <p className="mt-4 text-sm text-slate-600">Nothing after a few minutes? Check the spam folder, or try again with the address you signed up with.</p>
        <button type="button" className={buttonClass("secondary", "md", "mt-4 w-full")} onClick={() => setSentTo(null)}>
          Use a different address
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle="Enter the e-mail address of your account and we will send you a link to choose a new password."
      footer={
        <Link href="/login" className="font-semibold text-brand-700 hover:underline">
          Back to log in
        </Link>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {problem ? <Alert tone="error">{problem}</Alert> : null}
        <Field label="E-mail address" htmlFor={emailId}>
          <input id={emailId} type="email" className="input" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" inputMode="email" autoFocus required maxLength={254} />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>
          Send reset link
        </Button>
      </form>
    </AuthShell>
  );
}

export function ResetPasswordForm() {
  const router = useRouter();
  const query = useSearchParams();
  const token = query.get("token") ?? "";
  const passwordId = useId();
  const confirmId = useId();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 10) {
      setProblem("Choose a password of at least 10 characters.");
      return;
    }
    if (password !== confirmation) {
      setProblem("The two passwords are not the same.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/auth/reset-password", { body: { token, password } });
      router.replace("/login?reset=1");
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };

  if (!token) {
    return (
      <AuthShell title="This link is not complete">
        <Alert tone="warning">The reset link is missing its code. Open the link from the e-mail again, or request a new one.</Alert>
        <Link href="/forgot-password" className={buttonClass("primary", "md", "mt-5 w-full")}>
          Request a new link
        </Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Choose a new password" subtitle="You will be signed out on every device and can log in with the new password straight away.">
      <form onSubmit={submit} className="space-y-4">
        {problem ? (
          <Alert tone="error">
            {problem}{" "}
            {problem.includes("not valid") ? (
              <Link href="/forgot-password" className="font-semibold underline">
                Request a new link
              </Link>
            ) : null}
          </Alert>
        ) : null}
        <Field label="New password" htmlFor={passwordId}>
          <PasswordInput id={passwordId} value={password} onChange={setPassword} autoComplete="new-password" autoFocus />
          <PasswordStrength password={password} />
        </Field>
        <Field label="Repeat the new password" htmlFor={confirmId}>
          <PasswordInput id={confirmId} value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>
          Save new password
        </Button>
      </form>
    </AuthShell>
  );
}
