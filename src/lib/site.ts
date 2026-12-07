/** Site-wide constants. The product name can be changed with NEXT_PUBLIC_APP_NAME when the site is built. */
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || "Paperloom";

/**
 * Who puts this copy of the site on the web. Shown on the privacy policy and the terms of use.
 * Set NEXT_PUBLIC_OPERATOR_NAME and NEXT_PUBLIC_CONTACT_EMAIL when building the site that goes live.
 */
export const OPERATOR_NAME = process.env.NEXT_PUBLIC_OPERATOR_NAME || "";
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "";
