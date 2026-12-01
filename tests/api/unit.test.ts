/**
 * Fast checks of the pure building blocks: no server, no engine.
 * Address classification (SSRF), client address selection, redirects, option
 * validation, the tool registry and the generated API reference.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { compactPageList, formatBytes, formatRetention, parsePageList } from "../../src/lib/format";
import { DEFAULT_PLANS, planFeatures } from "../../src/lib/plans";
import { safeNextPath } from "../../src/lib/safe-next";
import { ELEMENT_TYPES_BY_TOOL, toolReference } from "../../src/lib/tools/api-reference";
import { CATEGORIES, getTool, TOOLS, toolsInCategory } from "../../src/lib/tools/registry";
import { OptionError, validateOptions } from "../../src/lib/tools/validate";
import { decryptSecrets, encryptSecrets, hashPassword, hashToken, isId, newId, newToken, verifyPassword } from "../../src/server/crypto";
import { pickClientAddress } from "../../src/server/http";
import { assertPublicUrl, BlockedUrlError, isPrivateAddress, isPublicHost } from "../../src/server/net-guard";
import { sniffFile } from "../../src/server/sniff";
import { ensureSamples, ROOT, SAMPLES } from "./harness";

describe("Private address detection (SSRF guard)", () => {
  it("treats loopback, private, link-local and special ranges as private", () => {
    const blocked = [
      "127.0.0.1",
      "127.255.255.254",
      "0.0.0.0",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::FFFF:10.0.0.1",
      "0:0:0:0:0:ffff:c0a8:101",
      "::127.0.0.1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%eth0",
      "fec0::1",
      "ff02::1",
      "64:ff9b::7f00:1",
      "2002:7f00:1::1",
      "2002:c0a8:101::1",
      "2001:db8::1",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
      "100::1",
      "not-an-address",
      "",
    ];
    for (const address of blocked) {
      assert.equal(isPrivateAddress(address), true, `${address} must be blocked`);
    }
  });

  it("lets genuinely public addresses through", () => {
    for (const address of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.15.255.255", "172.32.0.1", "192.167.1.1", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "::ffff:8.8.8.8", "::ffff:808:808", "2002:808:808::1"]) {
      assert.equal(isPrivateAddress(address), false, `${address} is public`);
    }
  });

  it("refuses private hosts however they are spelled in a URL", async () => {
    const urls = [
      "http://localhost/",
      "http://LOCALHOST:8080/",
      "http://api.localhost/",
      "http://printer.local/",
      "http://metadata.google.internal/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f000001/",
      "http://0177.0.0.1/",
      "http://127.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[0:0:0:0:0:ffff:a9fe:a9fe]/",
      "http://169.254.169.254/latest/meta-data/",
      "http://user:secret@example.com/",
      "file:///etc/passwd",
      "gopher://example.com/",
      "not a url",
    ];
    for (const url of urls) {
      await assert.rejects(assertPublicUrl(url), BlockedUrlError, `${url} must be refused`);
    }
    assert.equal(await isPublicHost("[::1]"), false);
    assert.equal(await isPublicHost("this-host-does-not-exist.invalid"), false, "a name that does not resolve is not reachable");
    const allowed = await assertPublicUrl("https://8.8.8.8/path?x=1");
    assert.equal(allowed.hostname, "8.8.8.8");
  });
});

describe("Client address selection", () => {
  const direct = { trustProxy: false, hops: 1, socketAppended: true };
  const proxied = { trustProxy: true, hops: 1, socketAppended: true };

  it("uses the socket address when no proxy is trusted", () => {
    assert.equal(pickClientAddress("198.51.100.7", direct), "198.51.100.7");
    assert.equal(pickClientAddress("1.2.3.4, 198.51.100.7", direct), "198.51.100.7", "anything a client put in front is ignored");
    assert.equal(pickClientAddress(null, direct), null);
    assert.equal(pickClientAddress("", direct), null);
  });

  it("uses the entry written by the outermost trusted proxy", () => {
    assert.equal(pickClientAddress("203.0.113.9, 10.0.0.2", proxied), "203.0.113.9");
    assert.equal(pickClientAddress("6.6.6.6, 203.0.113.9, 10.0.0.2", proxied), "203.0.113.9", "a forged first entry does not win");
    assert.equal(pickClientAddress("6.6.6.6, 203.0.113.9, 172.16.0.5, 10.0.0.2", { ...proxied, hops: 2 }), "203.0.113.9");
    assert.equal(pickClientAddress("10.0.0.2", proxied), "10.0.0.2", "a request that bypassed the proxy is keyed by its own address");
    assert.equal(pickClientAddress("6.6.6.6, 203.0.113.9", { trustProxy: true, hops: 1, socketAppended: false }), "203.0.113.9");
  });
});

describe("Redirect targets after login", () => {
  it("accepts only paths on this site", () => {
    assert.equal(safeNextPath("/pricing"), "/pricing");
    assert.equal(safeNextPath("/account?tab=history"), "/account?tab=history");
    for (const hostile of ["https://evil.example/", "//evil.example/", "/\\evil.example", "javascript:alert(1)", "evil.example", "", null, undefined, "/ok\nSet-Cookie: x=1"]) {
      assert.equal(safeNextPath(hostile), "/account", `${JSON.stringify(hostile)} must fall back`);
    }
  });
});

describe("Secrets and identifiers", () => {
  it("hashes passwords with a salt and verifies them", async () => {
    const first = await hashPassword("correct horse battery staple");
    const second = await hashPassword("correct horse battery staple");
    assert.match(first, /^scrypt\$32768\$8\$1\$/);
    assert.notEqual(first, second, "every hash has its own salt");
    assert.equal(await verifyPassword("correct horse battery staple", first), true);
    assert.equal(await verifyPassword("correct horse battery stable", first), false);
    assert.equal(await verifyPassword("anything", "plaintext-or-garbage"), false);
  });

  it("encrypts queued secrets and detects tampering", () => {
    const sealed = encryptSecrets({ fields: { password: "s3cret!" }, filePasswords: { abc: "open" } }) as string;
    assert.ok(!sealed.includes("s3cret!") && !sealed.includes("open"));
    assert.deepEqual(decryptSecrets(sealed), { fields: { password: "s3cret!" }, filePasswords: { abc: "open" } });
    assert.notEqual(encryptSecrets({ a: "1" }), encryptSecrets({ a: "1" }), "a fresh nonce is used every time");
    const parts = sealed.split(".");
    const flipped = Buffer.from(parts[3], "base64url");
    flipped[0] ^= 0xff;
    assert.throws(() => decryptSecrets([parts[0], parts[1], parts[2], flipped.toString("base64url")].join(".")), "a modified payload is rejected");
    assert.equal(encryptSecrets({}), null);
    assert.deepEqual(decryptSecrets(null), {});
  });

  it("generates unguessable identifiers and stores only token digests", () => {
    const ids = new Set(Array.from({ length: 500 }, () => newId()));
    assert.equal(ids.size, 500);
    assert.ok([...ids].every(isId));
    assert.equal(isId("../../etc/passwd"), false);
    assert.equal(isId("A".repeat(32)), false);
    assert.ok(newToken().length >= 43);
    assert.match(hashToken("abc"), /^[a-f0-9]{64}$/);
    assert.notEqual(hashToken("abc"), hashToken("abd"));
  });
});

describe("Content sniffing", () => {
  it("recognises each sample by its content and rejects files that pretend", async () => {
    ensureSamples();
    const file = (name: string) => path.join(SAMPLES, name);
    const size = (name: string) => readFileSync(file(name)).length;
    const all = ["pdf", "image", "word", "excel", "powerpoint", "html", "text", "epub", "certificate"] as const;
    const expectations: Array<[string, string]> = [
      ["report.pdf", "pdf"],
      ["locked.pdf", "pdf"],
      ["landscape.jpg", "image"],
      ["logo.png", "image"],
      ["picture.webp", "image"],
      ["banner.gif", "image"],
      ["fax.tiff", "image"],
      ["proposal.docx", "word"],
      ["budget.xlsx", "excel"],
      ["kickoff.pptx", "powerpoint"],
      ["novella.epub", "epub"],
      ["page.html", "html"],
      ["signer.p12", "certificate"],
    ];
    for (const [name, kind] of expectations) {
      const extension = name.split(".").pop() as string;
      assert.equal(await sniffFile(file(name), size(name), extension, [...all]), kind, name);
    }
    assert.equal(await sniffFile(file("notes.txt"), size("notes.txt"), "txt", ["text"]), "text");
    assert.equal(await sniffFile(file("contacts.csv"), size("contacts.csv"), "csv", ["excel"]), "excel");
    assert.equal(await sniffFile(file("renamed-text.pdf"), size("renamed-text.pdf"), "pdf", ["pdf"]), null, "text renamed to .pdf");
    assert.equal(await sniffFile(file("report.pdf"), size("report.pdf"), "jpg", ["image"]), null, "a PDF renamed to .jpg");
    assert.equal(await sniffFile(file("proposal.docx"), size("proposal.docx"), "xlsx", ["excel"]), null, "a Word file renamed to .xlsx");
    assert.equal(await sniffFile(file("budget.xlsx"), size("budget.xlsx"), "epub", ["epub"]), null);
    assert.equal(await sniffFile(file("page.html"), size("page.html"), "txt", ["text"]), null, "HTML is not accepted as plain text");
  });
});

describe("Tool registry", () => {
  it("defines the 46 tools in six categories, each complete", () => {
    assert.equal(TOOLS.length, 46);
    assert.equal(new Set(TOOLS.map((tool) => tool.slug)).size, 46, "slugs are unique");
    const counts = Object.fromEntries(CATEGORIES.map((category) => [category.id, toolsInCategory(category.id).length]));
    assert.deepEqual(counts, { organize: 10, optimize: 5, "to-pdf": 8, "from-pdf": 8, edit: 9, security: 6 });
    const reserved = new Set(["api", "account", "login", "register", "pricing", "tools", "security", "privacy", "terms", "api-docs", "forgot-password", "reset-password", "pdfjs", "_next"]);
    const icons = readFileSync(path.join(ROOT, "src", "components", "tool-icon.tsx"), "utf8");
    for (const tool of TOOLS) {
      assert.match(tool.slug, /^[a-z][a-z-]+[a-z]$/);
      assert.ok(!reserved.has(tool.slug), `${tool.slug} collides with a page`);
      assert.ok(tool.title && tool.tagline && tool.description.length > 30 && tool.actionLabel && tool.busyLabel && tool.doneTitle, tool.slug);
      assert.equal(tool.steps.length, 3);
      assert.ok(tool.faq.length >= 1, `${tool.slug} has no FAQ`);
      assert.ok(tool.accepts.length >= 1 && tool.maxFiles >= Math.max(1, tool.minFiles));
      assert.ok(new RegExp(`\\b${tool.icon === "Image" ? "ImageIcon" : tool.icon}\\b`).test(icons), `${tool.slug}: icon ${tool.icon} is not registered`);
      for (const next of tool.next ?? []) {
        assert.ok(getTool(next), `${tool.slug} suggests the unknown tool ${next}`);
      }
      const keys = tool.fields.map((field) => field.key);
      assert.equal(new Set(keys).size, keys.length, `${tool.slug} has duplicate option keys`);
      for (const field of tool.fields) {
        if (field.showWhen) {
          assert.ok(keys.includes(field.showWhen.field), `${tool.slug}.${field.key} depends on an unknown field`);
        }
      }
    }
  });

  it("has an engine handler for every tool", () => {
    const main = readFileSync(path.join(ROOT, "engine", "pdfengine", "__main__.py"), "utf8");
    const handled = new Set([...main.matchAll(/^\s+"([a-z-]+)":\s/gm)].map((match) => match[1]));
    for (const tool of TOOLS) {
      assert.ok(handled.has(tool.slug), `the engine has no handler for ${tool.slug}`);
    }
  });

  it("keeps the documented element types in step with the engine", () => {
    const source = readFileSync(path.join(ROOT, "engine", "pdfengine", "edit.py"), "utf8");
    const table = /TOOL_ELEMENT_TYPES[^=]*=\s*\{([\s\S]*?)\n\}/.exec(source);
    assert.ok(table, "TOOL_ELEMENT_TYPES was not found in the engine");
    const engine: Record<string, string[]> = {};
    for (const row of table[1].matchAll(/"([a-z-]+)":\s*\{([^}]*)\}/g)) {
      engine[row[1]] = [...row[2].matchAll(/"([a-z]+)"/g)].map((match) => match[1]).sort();
    }
    const documented = Object.fromEntries(Object.entries(ELEMENT_TYPES_BY_TOOL).map(([slug, types]) => [slug, [...types].sort()]));
    assert.deepEqual(documented, engine);
  });
});

describe("Option validation", () => {
  const context = { fileCount: 2, assetKeys: [] as string[] };

  it("accepts every example of the API reference", () => {
    for (const tool of TOOLS) {
      const reference = toolReference(tool);
      const assetKeys = Object.keys((reference.example.assets as Record<string, string> | undefined) ?? {});
      const fileCount = (reference.example.files as unknown[]).length;
      assert.doesNotThrow(() => validateOptions(tool, reference.example.options, { fileCount, assetKeys }), `the documented example for ${tool.slug} is rejected by the validator`);
      assert.ok(fileCount >= tool.minFiles && fileCount <= tool.maxFiles, `${tool.slug}: the example uses ${fileCount} files`);
      for (const option of reference.options) {
        assert.ok(option.key && option.type && option.description, `${tool.slug}: incomplete documentation for ${option.key}`);
      }
    }
  });

  it("fills in defaults and drops anything a tool does not declare", () => {
    const compress = getTool("compress-pdf")!;
    assert.deepEqual(validateOptions(compress, undefined, context).options, { level: "recommended" });
    const result = validateOptions(compress, { level: "extreme", evil: "rm -rf /", outputDir: "C:/", constructor: { prototype: {} } }, context);
    assert.deepEqual(result.options, { level: "extreme" });
    assert.deepEqual(result.secrets, {});
  });

  it("separates passwords from ordinary options", () => {
    const protect = getTool("protect-pdf")!;
    const result = validateOptions(protect, { password: "open sesame 42", encryption: "aes128" }, context);
    assert.equal(result.secrets.password, "open sesame 42");
    assert.ok(!JSON.stringify(result.options).includes("open sesame"), "the password is not part of the stored options");
    assert.equal(result.options.encryption, "aes128");
    assert.throws(() => validateOptions(protect, {}, context), OptionError);
  });

  it("only validates options that apply to the chosen mode", () => {
    const split = getTool("split-pdf")!;
    assert.deepEqual(validateOptions(split, { mode: "fixed", every: 4, ranges: "this is ignored in fixed mode" }, context).options, { mode: "fixed", every: 4 });
    assert.throws(() => validateOptions(split, { mode: "ranges" }, context), /required/);
    assert.throws(() => validateOptions(split, { mode: "fixed", every: 0 }, context), /between 1 and 10000/);
  });

  it("rejects malformed structured payloads", () => {
    const edit = getTool("edit-pdf")!;
    const bad: unknown[] = [
      { elements: "not a list" },
      { elements: [null] },
      { elements: [{ type: "text", page: 0, x: 0, y: 0, w: 0.1, h: 0.1 }] },
      { elements: [{ type: "text", page: 1.5, x: 0, y: 0, w: 0.1, h: 0.1 }] },
      { elements: [{ type: "text", page: 1, x: "NaN", y: 0, w: 0.1, h: 0.1 }] },
      { elements: [{ type: "ink", page: 1, strokes: "x" }] },
      { elements: [{ type: "image", page: 1, x: 0, y: 0, w: 0.1, h: 0.1 }] },
      { elements: [{ type: "image", page: 1, x: 0, y: 0, w: 0.1, h: 0.1, dataUrl: "data:text/html;base64,PHNjcmlwdD4=" }] },
      { elements: [{ type: "rect", page: 1, x: 0, y: 0, w: 0.1, h: 0.1, fill: "url(javascript:alert(1))" }] },
      { elements: Array.from({ length: 3001 }, () => ({ type: "rect", page: 1, x: 0, y: 0, w: 0.1, h: 0.1 })) },
    ];
    for (const options of bad) {
      assert.throws(() => validateOptions(edit, options, context), OptionError, JSON.stringify(options).slice(0, 80));
    }
    const html = getTool("html-to-pdf")!;
    for (const source of [undefined, {}, { type: "url", url: "ftp://x" }, { type: "url", url: "javascript:alert(1)" }, { type: "code", html: "" }, { type: "file" }]) {
      assert.throws(() => validateOptions(html, { source }, { fileCount: 0, assetKeys: [] }), OptionError, JSON.stringify(source));
    }
    const organize = getTool("organize-pdf")!;
    assert.throws(() => validateOptions(organize, { pages: [{ source: 2, page: 1 }] }, context), /page order/);
    assert.throws(() => validateOptions(organize, { pages: [{ source: 0, page: 1, rotate: 45 }] }, context), /90 degrees/);
    const forms = getTool("fill-pdf-forms")!;
    assert.throws(() => validateOptions(forms, { values: ["a"] }, context), /form values/);
    assert.deepEqual(validateOptions(forms, { values: { a: "x", b: true } }, context).options.values, { a: "x", b: true });
  });
});

describe("Formatting helpers and plans", () => {
  it("parses and prints page lists", () => {
    assert.deepEqual(parsePageList("1-3, 7, 10-", 12), [1, 2, 3, 7, 10, 11, 12]);
    assert.deepEqual(parsePageList("3-1", 5), [3, 2, 1]);
    assert.deepEqual(parsePageList("-2", 5), [1, 2]);
    assert.equal(parsePageList("0", 5), null);
    assert.equal(parsePageList("6", 5), null);
    assert.equal(parsePageList("1,a", 5), null);
    assert.equal(compactPageList([7, 1, 2, 3, 3, 10]), "1-3, 7, 10");
    assert.equal(formatBytes(1536), "1.50 KB");
    assert.equal(formatBytes(5 * 1024 * 1024), "5.00 MB");
    assert.equal(formatRetention(120), "2 hours");
    assert.equal(formatRetention(45), "45 minutes");
    assert.equal(formatRetention(2880), "2 days");
  });

  it("describes plans from their actual limits", () => {
    assert.ok(DEFAULT_PLANS.guest.limits.dailyTasks < DEFAULT_PLANS.free.limits.dailyTasks);
    assert.ok(DEFAULT_PLANS.free.limits.maxFileMb < DEFAULT_PLANS.pro.limits.maxFileMb);
    assert.ok(DEFAULT_PLANS.pro.limits.priority < DEFAULT_PLANS.business.limits.priority);
    assert.equal(DEFAULT_PLANS.business.limits.apiAccess, true);
    assert.equal(DEFAULT_PLANS.pro.limits.apiAccess, false);
    const features = planFeatures("business", { ...DEFAULT_PLANS.business.limits, maxFileMb: 3000, teamSeats: 25 });
    assert.ok(features.includes("Files up to 3 GB"));
    assert.ok(features.includes("Team of up to 25 members on one bill"));
    assert.ok(features.includes("REST API access with API keys"));
  });
});

describe("Development server", () => {
  it("lets pages opened through this computer's own addresses use hot reload", async (context) => {
    // Without this, a page opened from a phone (http://192.168.x.x:3000) loads but stays dead:
    // Next.js refuses the hot-reload connection to other hosts and the page never becomes interactive.
    if (process.env.NODE_ENV === "production") {
      context.skip("the setting only exists in development");
      return;
    }
    process.env.DEV_ALLOWED_ORIGINS = "https://Demo.Tunnel.example:8443/path, *.preview.example";
    const { default: config } = await import("../../next.config");
    const allowed = config.allowedDevOrigins ?? [];
    for (const addresses of Object.values(networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (!address.internal && address.family === "IPv4") {
          assert.ok(allowed.includes(address.address), `${address.address} is one of this computer's addresses and must be allowed`);
        }
      }
    }
    assert.ok(allowed.includes(hostname().toLowerCase()), "the computer's name is allowed");
    assert.ok(allowed.includes("demo.tunnel.example") && allowed.includes("*.preview.example"), `hosts from DEV_ALLOWED_ORIGINS are allowed: ${JSON.stringify(allowed)}`);
    assert.ok(allowed.every((host) => !/[:/]/.test(host)), "entries are host names, without scheme, port or path");

    const headers = (await config.headers?.()) ?? [];
    const everywhere = headers.find((rule) => rule.source === "/:path*")?.headers.map((header) => header.key) ?? [];
    assert.ok(everywhere.includes("Content-Security-Policy"));
    assert.ok(!everywhere.includes("Cross-Origin-Opener-Policy"), "not sent in development: browsers reject it on plain HTTP network addresses and log an error for every page");
  });
});
