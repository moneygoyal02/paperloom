/**
 * Which of the two builds this is (docs/09-phase-2-plan.md, section 4.2).
 *
 * The static build (`npm run build:static`) is plain files for a static host: no server routes, no
 * uploads, nothing to ask a server for. Everything else - `npm run dev`, `npm run build` - has the
 * server behind it.
 */
export const STATIC_BUILD = process.env.NEXT_PUBLIC_BUILD_TARGET === "static";
