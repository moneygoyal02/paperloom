import clsx from "clsx";

import { APP_NAME } from "@/lib/site";

/** The Paperloom mark: a sheet of paper woven from three threads. Original artwork. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className ?? "size-8"} aria-hidden>
      <defs>
        <linearGradient id="paperloom-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7459f7" />
          <stop offset="1" stopColor="#4423b0" />
        </linearGradient>
      </defs>
      <path d="M7 2.5h12.2L26 9.3V26a3.5 3.5 0 0 1-3.5 3.5h-15A3.5 3.5 0 0 1 4 26V6a3.5 3.5 0 0 1 3-3.5Z" fill="url(#paperloom-mark)" />
      <path d="M19 2.5V7a2.5 2.5 0 0 0 2.5 2.5H26Z" fill="#fff" fillOpacity="0.35" />
      <path d="M9 15.5h3.2m3 0H22M9 19.5h7.4m3 0H22M9 23.5h1.6m3 0H22" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Logo({ className, light = false }: { className?: string; light?: boolean }) {
  return (
    <span className={clsx("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className={clsx("text-lg font-semibold tracking-tight", light ? "text-white" : "text-slate-950")}>{APP_NAME}</span>
    </span>
  );
}
