import { formatRetention } from "./format";

/** Site-wide constants. The product name can be changed with NEXT_PUBLIC_APP_NAME. */
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || "Paperloom";

export const SITE_DESCRIPTION = "Merge, split, compress, convert, edit, sign and protect PDF files. 46 free online PDF tools that process your documents privately and delete them automatically.";

/**
 * How long files are kept, as text for server-rendered pages ("2 hours").
 * Follows FILE_RETENTION_MINUTES; static pages pick it up at build time.
 */
export const RETENTION_TEXT = formatRetention(Math.max(1, Math.round(Number(process.env.FILE_RETENTION_MINUTES) || 120)));

/**
 * Who runs this installation. Shown on the privacy policy and the terms of use.
 * Set NEXT_PUBLIC_OPERATOR_NAME and NEXT_PUBLIC_CONTACT_EMAIL before going live.
 */
export const OPERATOR_NAME = process.env.NEXT_PUBLIC_OPERATOR_NAME || "";
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "";
