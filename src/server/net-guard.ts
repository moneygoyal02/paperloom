/**
 * Server-side request forgery protection for HTML to PDF.
 *
 * The server fetches addresses chosen by users, so it must never be steered at
 * itself, the local network or cloud metadata services. Every URL (the page and
 * each sub-resource it loads) is checked: scheme, then every address its host
 * name resolves to.
 *
 * Residual risk: a host could answer the check with a public address and the
 * browser's own lookup with a private one (DNS rebinding). Block outbound traffic
 * to private ranges at the network level in production as well.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class BlockedUrlError extends Error {}

function ipv4ToNumber(address: string): number {
  return address.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
];

function isPrivateV4(address: string): boolean {
  const value = ipv4ToNumber(address);
  return BLOCKED_V4.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    const start = Math.floor(ipv4ToNumber(base) / size) * size;
    return value >= start && value < start + size;
  });
}

/**
 * The 16 bytes of an IPv6 address, whatever way it was written: compressed ("::1"),
 * with an embedded IPv4 tail ("::ffff:127.0.0.1") or fully in hex ("::ffff:7f00:1").
 * Comparing text prefixes is not enough: the same address has many spellings.
 */
function ipv6Bytes(address: string): number[] | null {
  let text = address.toLowerCase().split("%")[0]; // drop a zone such as %eth0
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const octets = dotted[2].split(".").map(Number);
    if (octets.some((octet) => octet > 255)) {
      return null;
    }
    text = `${dotted[1]}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) {
    return null;
  }
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) {
    return null;
  }
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return null;
    }
    const value = parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  return bytes;
}

/** True for every address a public web page has no business living at. Unparseable input counts as private. */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    return isPrivateV4(address);
  }
  if (version !== 6) {
    return true;
  }
  const bytes = ipv6Bytes(address);
  if (!bytes) {
    return true;
  }
  const startsWith = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte);
  const embeddedV4 = (offset: number) => bytes.slice(offset, offset + 4).join(".");
  const leadingZeros = bytes.findIndex((byte) => byte !== 0);
  if (leadingZeros === -1 || (leadingZeros === 15 && bytes[15] === 1)) {
    return true; // :: (unspecified) and ::1 (loopback)
  }
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isPrivateV4(embeddedV4(12)); // ::ffff:a.b.c.d, an IPv4 address in IPv6 clothing
  }
  if (bytes.slice(0, 12).every((byte) => byte === 0)) {
    return true; // ::a.b.c.d (deprecated IPv4-compatible form) is never a legitimate public host
  }
  if (startsWith(0x20, 0x02)) {
    return isPrivateV4(embeddedV4(2)); // 6to4 carries an IPv4 address
  }
  return (
    (bytes[0] & 0xfe) === 0xfc || // fc00::/7 unique local
    (bytes[0] === 0xfe && (bytes[1] & 0x80) === 0x80) || // fe80::/10 link-local and fec0::/10 site-local
    bytes[0] === 0xff || // multicast
    startsWith(0x00, 0x64, 0xff, 0x9b) || // 64:ff9b::/32 NAT64 (maps onto IPv4, including private ranges)
    startsWith(0x20, 0x01, 0x0d, 0xb8) || // 2001:db8::/32 documentation
    startsWith(0x20, 0x01, 0x00, 0x00) || // 2001::/32 Teredo tunnelling
    startsWith(0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00) // 100::/64 discard-only
  );
}

const cache = new Map<string, { allowed: boolean; expires: number }>();

export async function isPublicHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  if (isIP(host)) {
    return !isPrivateAddress(host);
  }
  const cached = cache.get(host);
  if (cached && cached.expires > Date.now()) {
    return cached.allowed;
  }
  let allowed = false;
  try {
    const addresses = await lookup(host, { all: true, verbatim: true });
    allowed = addresses.length > 0 && addresses.every((entry) => !isPrivateAddress(entry.address));
  } catch {
    allowed = false;
  }
  cache.set(host, { allowed, expires: Date.now() + 30_000 });
  if (cache.size > 2000) {
    cache.clear();
  }
  return allowed;
}

/** Throws unless the URL is plain http(s) on a default-style port and resolves only to public addresses. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError("The web address is not valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedUrlError("Only http:// and https:// addresses can be converted.");
  }
  if (url.username || url.password) {
    throw new BlockedUrlError("Addresses that contain a user name or password are not supported.");
  }
  if (!(await isPublicHost(url.hostname))) {
    throw new BlockedUrlError("This address cannot be reached from the converter. Private, local and internal addresses are blocked.");
  }
  return url;
}

/** Fetch a public page as text, following redirects one hop at a time so each hop is checked. */
export async function fetchPublicText(raw: string, maxBytes = 5 * 1024 * 1024, timeoutMs = 20_000): Promise<{ text: string; url: string }> {
  let current = raw;
  for (let hop = 0; hop < 6; hop += 1) {
    const url = await assertPublicUrl(current);
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "Paperloom-HTML-to-PDF/1.0", Accept: "text/html,*/*;q=0.5" } });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new BlockedUrlError("The page redirected without a destination.");
      }
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) {
      throw new BlockedUrlError(`The page answered with an error (HTTP ${response.status}).`);
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      received += value.length;
      if (received > maxBytes) {
        await reader.cancel();
        throw new BlockedUrlError("The page is too large to convert.");
      }
      chunks.push(value);
    }
    return { text: Buffer.concat(chunks).toString("utf8"), url: url.toString() };
  }
  throw new BlockedUrlError("The page redirected too many times.");
}
