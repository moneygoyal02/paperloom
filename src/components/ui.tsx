"use client";

/** Small, dependency-free UI primitives used across the app. */
import clsx from "clsx";
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cn } from "@/lib/cn";

import { buttonClass, type ButtonSize, type ButtonVariant } from "./button-class";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export function Button({ variant = "primary", size = "md", loading = false, className, children, disabled, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={buttonClass(variant, size, className)} disabled={disabled || loading} {...rest}>
      {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
      {children}
    </button>
  );
}

export function ButtonLink({
  href,
  variant = "primary",
  size = "md",
  className,
  children,
  ...rest
}: {
  href: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
  download?: boolean | string;
  prefetch?: boolean;
  "data-testid"?: string;
}) {
  // A file to save - an address of this tab - is a plain link; a page of the site goes through the router.
  if (rest.download !== undefined) {
    return (
      <a href={href} className={buttonClass(variant, size, className)} download={rest.download} data-testid={rest["data-testid"]}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={buttonClass(variant, size, className)} prefetch={rest.prefetch} data-testid={rest["data-testid"]}>
      {children}
    </Link>
  );
}

export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn("inline-flex size-8 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-40", className)}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={clsx("animate-spin", className ?? "size-5")} aria-hidden />;
}

type AlertTone = "info" | "success" | "warning" | "error";

const ALERT_STYLES: Record<AlertTone, { box: string; icon: ReactNode }> = {
  info: { box: "border-sky-200 bg-sky-50 text-sky-900", icon: <Info className="mt-0.5 size-4 shrink-0 text-sky-600" aria-hidden /> },
  success: { box: "border-emerald-200 bg-emerald-50 text-emerald-900", icon: <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> },
  warning: { box: "border-amber-200 bg-amber-50 text-amber-900", icon: <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden /> },
  error: { box: "border-red-200 bg-red-50 text-red-900", icon: <CircleAlert className="mt-0.5 size-4 shrink-0 text-red-600" aria-hidden /> },
};

export function Alert({ tone = "info", title, children, onClose, className }: { tone?: AlertTone; title?: string; children?: ReactNode; onClose?: () => void; className?: string }) {
  const style = ALERT_STYLES[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={clsx("flex gap-2.5 rounded-lg border px-3.5 py-3 text-sm", style.box, className)}>
      {style.icon}
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={clsx("break-words", title && "mt-0.5 opacity-90")}>{children}</div> : null}
      </div>
      {onClose ? (
        <button type="button" onClick={onClose} aria-label="Dismiss" className="shrink-0 rounded-md p-0.5 opacity-60 hover:opacity-100">
          <X className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

export function ProgressBar({ value, indeterminate = false, tone = "brand" }: { value: number; indeterminate?: boolean; tone?: "brand" | "emerald" | "red" }) {
  const color = tone === "emerald" ? "bg-emerald-500" : tone === "red" ? "bg-red-500" : "bg-brand-600";
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={indeterminate ? undefined : percent}>
      {indeterminate ? (
        <div className={clsx("h-full w-2/5 rounded-full animate-pulse-bar", color)} />
      ) : (
        <div className={clsx("h-full rounded-full transition-[width] duration-300 ease-out", color)} style={{ width: `${percent}%` }} />
      )}
    </div>
  );
}

export function Modal({ open, onClose, title, children, footer, wide = false }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Parents often pass a new onClose function on every render. Keeping the latest one in a ref
  // means the effect below runs only when the dialog opens or closes; otherwise it would move
  // the focus back to the panel after every keystroke typed into a field inside the dialog.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) {
      panel.focus(); // unless a field inside asked for the focus itself (autoFocus)
    }
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) {
    return null;
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={clsx("flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-xl bg-white shadow-lift outline-none animate-rise sm:rounded-xl", wide ? "sm:max-w-4xl" : "sm:max-w-md")}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">{children}</div>
        {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "brand" | "emerald" | "amber" | "red" }) {
  const tones = {
    slate: "bg-slate-100 text-slate-700",
    brand: "bg-brand-100 text-brand-800",
    emerald: "bg-emerald-100 text-emerald-800",
    amber: "bg-amber-100 text-amber-800",
    red: "bg-red-100 text-red-800",
  };
  return <span className={clsx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", tones[tone])}>{children}</span>;
}
