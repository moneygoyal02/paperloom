/**
 * Only same-site paths are accepted as a redirect target after logging in.
 * Anything else (absolute URLs, protocol-relative URLs, backslash tricks) falls back to a safe default.
 */
export function safeNextPath(value: string | null | undefined, fallback = "/account"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f]/.test(value)) {
    return fallback;
  }
  return value;
}
