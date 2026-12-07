/**
 * Fast checks of the pure building blocks: no server, no engine.
 * Address classification (SSRF), client address selection, option validation,
 * the tool registry and the limits.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import Database from "better-sqlite3";

import { compactPageList, formatBytes, formatRetention, parsePageList } from "../../src/lib/format";
import { DEFAULT_LIMITS, formatMegabytes } from "../../src/lib/limits";
import { CATEGORIES, getTool, TOOLS, toolsInCategory } from "../../src/lib/tools/registry";
import { OptionError, validateOptions } from "../../src/lib/tools/validate";
import { decryptSecrets, encryptSecrets, isId, newId } from "../../src/server/crypto";
import { migrate } from "../../src/server/db";
import { pickClientAddress } from "../../src/server/http";
import { assertPublicUrl, BlockedUrlError, isPrivateAddress, isPublicHost } from "../../src/server/net-guard";
import { sniffFile } from "../../src/server/sniff";
import { ensureSamples, ROOT, SAMPLES, TMP } from "./harness";
import { ELEMENT_TYPES_BY_TOOL, exampleRequest } from "./option-examples";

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

describe("Secrets and identifiers", () => {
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

  it("generates unguessable identifiers", () => {
    const ids = new Set(Array.from({ length: 500 }, () => newId()));
    assert.equal(ids.size, 500);
    assert.ok([...ids].every(isId));
    assert.equal(isId("../../etc/passwd"), false);
    assert.equal(isId("A".repeat(32)), false);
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
  it("defines the 43 tools in six categories, each complete", () => {
    assert.equal(TOOLS.length, 43);
    assert.equal(new Set(TOOLS.map((tool) => tool.slug)).size, 43, "slugs are unique");
    const counts = Object.fromEntries(CATEGORIES.map((category) => [category.id, toolsInCategory(category.id).length]));
    assert.deepEqual(counts, { organize: 10, optimize: 5, "to-pdf": 8, "from-pdf": 5, edit: 9, security: 6 });
    const reserved = new Set(["api", "tools", "security", "privacy", "terms", "pdfjs", "_next", "engine", "engine-check", "check-samples", "verification-build"]);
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

describe("No accounts", () => {
  it("has no page, route or dependency for sign-in, billing, API keys or history", () => {
    const directories = (folder: string) =>
      readdirSync(path.join(ROOT, folder), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    // "engine-check" is the verification page of the local engine (docs/09-phase-2-plan.md); it has nothing to do with accounts.
    assert.deepEqual(directories("src/app"), ["[tool]", "api", "engine-check", "privacy", "security", "terms", "tools"]);
    assert.deepEqual(directories("src/app/api"), ["health", "inspect", "jobs", "session", "uploads"]);
    const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    for (const name of ["stripe", "nodemailer", "@types/nodemailer"]) {
      assert.ok(!(name in manifest.dependencies) && !(name in manifest.devDependencies), `${name} is still a dependency`);
    }
    const schema = readFileSync(path.join(ROOT, "db", "migrations", "002_remove_accounts.sql"), "utf8");
    for (const table of ["users", "sessions", "password_resets", "api_keys", "teams", "team_members", "billing_events"]) {
      assert.match(schema, new RegExp(`DROP TABLE ${table};`), `${table} is not dropped`);
    }
  });
});

describe("Upgrading a database that had accounts", () => {
  it("keeps anonymous work, expires what belonged to accounts and drops every account table", () => {
    const scratch = path.join(TMP, `upgrade-${Date.now().toString(36)}`);
    const migrations = path.join(scratch, "migrations");
    mkdirSync(migrations, { recursive: true });
    const source = path.join(ROOT, "db", "migrations");
    copyFileSync(path.join(source, "001_initial.sql"), path.join(migrations, "001_initial.sql"));
    const db = new Database(path.join(scratch, "paperloom.db"));
    try {
      db.pragma("foreign_keys = ON");
      assert.deepEqual(migrate(db, migrations), ["001_initial.sql"]);

      // The state of a version 1 installation: one account with a session, a key and a team, and one anonymous visitor.
      const later = Date.now() + 3_600_000;
      db.prepare("INSERT INTO users (id, email, name, password_hash, plan, created_at, updated_at) VALUES ('u1', 'ada@example.com', 'Ada', 'hash', 'business', 1, 1)").run();
      db.prepare("INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at, last_seen_at) VALUES ('s1', 't1', 'u1', 1, ?, 1)").run(later);
      db.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at) VALUES ('k1', 'u1', 'ci', 'pl_', 'kh', 1)").run();
      db.prepare("INSERT INTO teams (id, owner_id, name, created_at) VALUES ('t1', 'u1', 'Team', 1)").run();
      db.prepare("INSERT INTO billing_events (id, type, created_at) VALUES ('e1', 'checkout.session.completed', 1)").run();
      const upload = db.prepare("INSERT INTO uploads (id, user_id, visitor_id, name, extension, kind, size, created_at, expires_at) VALUES (?, ?, ?, 'a.pdf', 'pdf', 'pdf', 10, 1, ?)");
      upload.run("upload-of-account", "u1", "visitor-a", later);
      upload.run("upload-of-api-key", "u1", null, later);
      upload.run("upload-of-visitor", null, "visitor-b", later);
      const job = db.prepare(
        "INSERT INTO jobs (id, user_id, visitor_id, ip, tool, status, priority, options_json, inputs_json, created_at, expires_at) VALUES (?, ?, ?, '203.0.113.9', 'merge-pdf', ?, ?, '{}', '[]', ?, ?)",
      );
      job.run("job-of-account", "u1", "visitor-a", "done", 10, 5, later);
      job.run("job-of-visitor", null, "visitor-b", "done", 0, 6, later);
      job.run("job-waiting", null, "visitor-b", "queued", 0, 7, later);

      copyFileSync(path.join(source, "002_remove_accounts.sql"), path.join(migrations, "002_remove_accounts.sql"));
      assert.deepEqual(migrate(db, migrations), ["002_remove_accounts.sql"]);
      assert.deepEqual(migrate(db, migrations), [], "a migration runs once");

      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);
      assert.deepEqual(tables, ["jobs", "schema_migrations", "uploads"]);
      const columns = (table: string) => (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name);
      for (const gone of ["user_id", "priority", "ip"]) {
        assert.ok(!columns("jobs").includes(gone), `jobs.${gone} is gone`);
      }
      assert.ok(!columns("uploads").includes("user_id"));

      const uploads = Object.fromEntries((db.prepare("SELECT id, visitor_id, expires_at FROM uploads").all() as Array<{ id: string; visitor_id: string; expires_at: number }>).map((row) => [row.id, row]));
      assert.equal(uploads["upload-of-visitor"].visitor_id, "visitor-b");
      assert.equal(uploads["upload-of-visitor"].expires_at, later, "an anonymous visitor keeps the files for their retention period");
      assert.equal(uploads["upload-of-account"].expires_at, 0, "files of an account are handed to the janitor at once");
      assert.equal(uploads["upload-of-api-key"].visitor_id, "", "a file uploaded with an API key had no browser: nobody can claim it");
      assert.equal(uploads["upload-of-api-key"].expires_at, 0);
      const jobs = Object.fromEntries((db.prepare("SELECT id, visitor_id, status, expires_at FROM jobs").all() as Array<{ id: string; visitor_id: string; status: string; expires_at: number }>).map((row) => [row.id, row]));
      assert.equal(jobs["job-of-account"].expires_at, 0);
      assert.equal(jobs["job-of-visitor"].expires_at, later);
      assert.equal(jobs["job-waiting"].status, "queued", "a waiting task is still waiting after the upgrade");
      assert.equal((db.prepare("SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1").get() as { id: string }).id, "job-waiting");
      assert.equal((db.pragma("foreign_key_check") as unknown[]).length, 0);
    } finally {
      db.close();
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

describe("Option validation", () => {
  const context = { fileCount: 2, assetKeys: [] as string[] };

  it("accepts an ordinary request for every tool", () => {
    for (const tool of TOOLS) {
      const example = exampleRequest(tool);
      assert.doesNotThrow(() => validateOptions(tool, example.options, { fileCount: example.fileCount, assetKeys: example.assetKeys }), `the example request for ${tool.slug} is rejected by the validator`);
      assert.ok(example.fileCount >= tool.minFiles && example.fileCount <= tool.maxFiles, `${tool.slug}: the example uses ${example.fileCount} files`);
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

describe("Formatting helpers and limits", () => {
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

  it("has one set of limits, the same for every visitor", () => {
    assert.deepEqual(Object.keys(DEFAULT_LIMITS).sort(), ["maxBatchFiles", "maxFileMb", "maxFilesPerTask", "maxOfficeFileMb"]);
    assert.ok(DEFAULT_LIMITS.maxOfficeFileMb <= DEFAULT_LIMITS.maxFileMb);
    assert.ok(DEFAULT_LIMITS.maxBatchFiles <= DEFAULT_LIMITS.maxFilesPerTask);
    assert.equal(formatMegabytes(200), "200 MB");
    assert.equal(formatMegabytes(1000), "1 GB");
    assert.equal(formatMegabytes(2500), "2.5 GB");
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

describe("Repository", () => {
  it("hides no source file behind an ignore rule", (context) => {
    // The rule "tools/" once matched src/lib/tools and src/app/tools as well. Four source files were
    // in no commit, and Tailwind, which skips what git ignores, left the classes of one page out of
    // the style sheet. So git is asked about every file of the folders that hold sources - by its
    // rules alone (--no-index), because a file that was added by force is still skipped by Tailwind.
    const folders = ["src", "scripts", "docs", "tests/api", "tests/engine", "local-engine/crates", "engine/pdfengine", "engine/tests"];
    const files: string[] = [];
    const collect = (folder: string): void => {
      for (const entry of readdirSync(path.join(ROOT, folder), { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (entry.name !== "__pycache__") {
            collect(`${folder}/${entry.name}`);
          }
        } else {
          files.push(`${folder}/${entry.name}`);
        }
      }
    };
    folders.forEach(collect);
    assert.ok(files.length > 200, "the folders of the sources were found");

    const asked = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], { cwd: ROOT, input: files.join("\n"), encoding: "utf8" });
    // 0: some are ignored, 1: none is, anything else: git is missing or this is not a checkout.
    if (asked.error || (asked.status !== 0 && asked.status !== 1)) {
      context.skip("not a git checkout, so there are no ignore rules to ask about");
      return;
    }
    assert.deepEqual(asked.stdout.split(/\r?\n/).filter(Boolean), [], "these source files match a rule of .gitignore");
  });
});
