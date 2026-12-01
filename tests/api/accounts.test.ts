/**
 * Accounts: registration, sessions, password recovery by e-mail, profile, history,
 * API keys, teams and account deletion. Password recovery runs through a real SMTP
 * conversation with a local test server, so the actual mail code is exercised.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { Client, GOOD_PASSWORD, registered, runScript, sample, startServer, uniqueEmail, type TestServer } from "./harness";
import { startSmtpSink, type SmtpSink } from "./smtp-sink";

let server: TestServer;
let mail: SmtpSink;

before(async () => {
  mail = await startSmtpSink();
  server = await startServer("accounts", {
    SMTP_URL: mail.url,
    PLAN_OVERRIDES: JSON.stringify({ business: { limits: { teamSeats: 2 } } }),
  });
});

after(async () => {
  await server?.stop();
  await mail?.close();
});

describe("Registration and sign-in", () => {
  it("validates new accounts and never stores or returns the password", async () => {
    const client = new Client(server.url);
    const email = uniqueEmail("signup");
    assert.equal((await client.post("/api/auth/register", { email: "not-an-address", password: GOOD_PASSWORD })).body.error.code, "INVALID_EMAIL");
    for (const weak of ["short", "aaaaaaaaaaaa", "password1234", "1234567890"]) {
      const refused = await client.post("/api/auth/register", { email, password: weak });
      assert.equal(refused.status, 400, `“${weak}” was accepted`);
      assert.equal(refused.body.error.code, "WEAK_PASSWORD");
    }
    const created = await client.raw("POST", "/api/auth/register", { body: JSON.stringify({ email: email.toUpperCase(), password: GOOD_PASSWORD, name: "  Grace Hopper  " }), headers: { "Content-Type": "application/json" } });
    assert.equal(created.status, 201);
    const cookie = created.headers.getSetCookie().find((line) => line.startsWith("pl_session="));
    assert.ok(cookie && /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie), "the session cookie is HttpOnly and SameSite");
    const body = await created.json();
    assert.equal(body.user.email, email, "addresses are stored in lower case");
    assert.equal(body.user.name, "Grace Hopper");
    assert.equal(body.user.plan, "free");
    assert.ok(!JSON.stringify(body).includes(GOOD_PASSWORD) && !("password_hash" in body.user) && !("passwordHash" in body.user));

    const duplicate = await new Client(server.url).post("/api/auth/register", { email, password: GOOD_PASSWORD });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.code, "EMAIL_IN_USE");

    const me = await client.get("/api/me");
    assert.equal(me.body.user.email, email);
    assert.equal(me.body.limits.plan, "free");
    assert.ok(me.body.limits.dailyTasks > (await new Client(server.url).get("/api/me")).body.limits.dailyTasks, "an account has a higher daily limit than a guest");
  });

  it("logs in and out, and gives the same answer for a wrong password and an unknown address", async () => {
    const { email } = await registered(server, "login");
    const client = new Client(server.url);
    const wrong = await client.post("/api/auth/login", { email, password: "definitely not right" });
    const unknown = await client.post("/api/auth/login", { email: uniqueEmail("ghost"), password: "definitely not right" });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(wrong.body, unknown.body, "the answers must not reveal which addresses have an account");
    assert.equal((await client.get("/api/me")).body.user, null);

    const ok = await client.post("/api/auth/login", { email: ` ${email.toUpperCase()} `, password: GOOD_PASSWORD });
    assert.equal(ok.status, 200);
    assert.equal((await client.get("/api/me")).body.user.email, email);
    assert.equal((await client.get("/api/account")).status, 200);

    assert.equal((await client.post("/api/auth/logout")).status, 200);
    assert.equal((await client.get("/api/me")).body.user, null);
    assert.equal((await client.get("/api/account")).status, 401);
    assert.equal((await client.get("/api/account")).body.error.code, "SIGN_IN_REQUIRED");
  });

  it("lists signed-in devices and signs the others out", async () => {
    const { client: laptop, email } = await registered(server, "devices");
    const phone = new Client(server.url, { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1" });
    assert.equal((await phone.post("/api/auth/login", { email, password: GOOD_PASSWORD })).status, 200);
    const account = await laptop.get("/api/account");
    assert.equal(account.body.sessions.length, 2);
    assert.equal(account.body.sessions.filter((session: { current: boolean }) => session.current).length, 1);
    assert.ok(account.body.sessions.some((session: { userAgent: string }) => /iPhone/.test(session.userAgent)));
    assert.ok(!JSON.stringify(account.body).includes("token"), "session tokens are never listed");

    const result = await laptop.call("DELETE", "/api/account/sessions");
    assert.equal(result.status, 200);
    assert.equal(result.body.signedOut, 1);
    assert.equal((await phone.get("/api/me")).body.user, null, "the other device is signed out");
    assert.equal((await laptop.get("/api/me")).body.user.email, email, "this device stays signed in");
  });
});

describe("Password recovery", () => {
  it("sends a single-use link by e-mail and signs out every device after the reset", async () => {
    const { client: oldDevice, email } = await registered(server, "recover", "Ada");
    const visitor = new Client(server.url);
    const before = mail.messages.length;
    const unknown = await visitor.post("/api/auth/forgot-password", { email: uniqueEmail("nobody") });
    const known = await visitor.post("/api/auth/forgot-password", { email });
    assert.equal(unknown.status, 200);
    assert.equal(known.status, 200);
    assert.deepEqual(unknown.body, known.body, "the answer does not reveal whether the address has an account");

    const message = await mail.waitFor(email);
    assert.equal(mail.messages.length, before + 1, "nothing is sent for an unknown address");
    assert.match(message.subject, /Reset your Paperloom password/);
    assert.match(message.from, /no-reply@paperloom\.test/);
    assert.ok(message.text.includes("Hello Ada"));
    const link = /https?:\/\/\S+\/reset-password\?token=([A-Za-z0-9_%-]+)/.exec(message.text);
    assert.ok(link, `no reset link in the message: ${message.text}`);
    assert.ok(link[0].startsWith(server.url), "the link points at this site");
    const token = decodeURIComponent(link[1]);
    assert.ok(token.length >= 40, "the token is long and random");

    const page = await visitor.raw("GET", `/reset-password?token=${encodeURIComponent(token)}`);
    assert.equal(page.status, 200);
    await page.arrayBuffer();

    assert.equal((await visitor.post("/api/auth/reset-password", { token: "made-up-token", password: "another good password 1" })).body.error.code, "INVALID_TOKEN");
    assert.equal((await visitor.post("/api/auth/reset-password", { token, password: "short" })).body.error.code, "WEAK_PASSWORD");
    const reset = await visitor.post("/api/auth/reset-password", { token, password: "another good password 1" });
    assert.equal(reset.status, 200);
    const reused = await visitor.post("/api/auth/reset-password", { token, password: "yet another password 2" });
    assert.equal(reused.status, 400, "a reset link works once");
    assert.equal(reused.body.error.code, "INVALID_TOKEN");

    assert.equal((await oldDevice.get("/api/me")).body.user, null, "existing sessions end when the password is reset");
    assert.equal((await visitor.post("/api/auth/login", { email, password: GOOD_PASSWORD })).status, 401, "the old password no longer works");
    assert.equal((await visitor.post("/api/auth/login", { email, password: "another good password 1" })).status, 200);
  });

  it("replaces an older link when a new one is requested, and limits requests per account", async () => {
    const { email } = await registered(server, "relink");
    const visitor = new Client(server.url);
    const tokens: string[] = [];
    for (let round = 0; round < 2; round += 1) {
      const count = mail.messages.filter((message) => message.to.includes(email)).length;
      assert.equal((await visitor.post("/api/auth/forgot-password", { email })).status, 200);
      for (let attempt = 0; attempt < 100 && mail.messages.filter((message) => message.to.includes(email)).length === count; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const message = await mail.waitFor(email);
      tokens.push(decodeURIComponent(/token=([A-Za-z0-9_%-]+)/.exec(message.text)?.[1] ?? ""));
    }
    assert.notEqual(tokens[0], tokens[1]);
    assert.equal((await visitor.post("/api/auth/reset-password", { token: tokens[0], password: "a brand new password 3" })).body.error.code, "INVALID_TOKEN", "the first link was replaced");
    assert.equal((await visitor.post("/api/auth/forgot-password", { email })).status, 200);
    const fourth = await visitor.post("/api/auth/forgot-password", { email });
    assert.equal(fourth.status, 429, "at most three reset e-mails per hour for one account");
  });
});

describe("Profile, password and history", () => {
  it("updates the profile; changing the e-mail address needs the password", async () => {
    const { client, email } = await registered(server, "profile", "Old Name");
    const renamed = await client.call("PATCH", "/api/account", { name: "New Name" });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.user.name, "New Name");

    const newEmail = uniqueEmail("moved");
    assert.equal((await client.call("PATCH", "/api/account", { email: newEmail })).status, 403);
    assert.equal((await client.call("PATCH", "/api/account", { email: newEmail, currentPassword: "wrong password 123" })).status, 403);
    const { email: taken } = await registered(server, "taken");
    assert.equal((await client.call("PATCH", "/api/account", { email: taken, currentPassword: GOOD_PASSWORD })).body.error.code, "EMAIL_IN_USE");
    const moved = await client.call("PATCH", "/api/account", { email: newEmail, currentPassword: GOOD_PASSWORD });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.user.email, newEmail);
    assert.equal((await new Client(server.url).post("/api/auth/login", { email, password: GOOD_PASSWORD })).status, 401, "the old address no longer logs in");
    assert.equal((await new Client(server.url).post("/api/auth/login", { email: newEmail, password: GOOD_PASSWORD })).status, 200);
  });

  it("changes the password and signs out other devices", async () => {
    const { client, email } = await registered(server, "password");
    const other = new Client(server.url);
    assert.equal((await other.post("/api/auth/login", { email, password: GOOD_PASSWORD })).status, 200);
    assert.equal((await client.post("/api/account/password", { currentPassword: "not my password", newPassword: "a much better password 9" })).status, 403);
    assert.equal((await client.post("/api/account/password", { currentPassword: GOOD_PASSWORD, newPassword: "tiny" })).body.error.code, "WEAK_PASSWORD");
    assert.equal((await client.post("/api/account/password", { currentPassword: GOOD_PASSWORD, newPassword: "a much better password 9" })).status, 200);
    assert.equal((await client.get("/api/me")).body.user.email, email, "the device that changed the password stays signed in");
    assert.equal((await other.get("/api/me")).body.user, null, "other devices are signed out");
    assert.equal((await other.post("/api/auth/login", { email, password: GOOD_PASSWORD })).status, 401);
    assert.equal((await other.post("/api/auth/login", { email, password: "a much better password 9" })).status, 200);
  });

  it("keeps a processing history per account that nobody else can see", async () => {
    const { client, email } = await registered(server, "history");
    const first = await client.run("merge-pdf", [await client.upload("merge-pdf", "report.pdf"), await client.upload("merge-pdf", "appendix.pdf")]);
    const failed = await client.fail("unlock-pdf", [await client.upload("unlock-pdf", "locked.pdf")]);
    assert.equal(failed.code, "PASSWORD_REQUIRED");
    await client.run("protect-pdf", [await client.upload("protect-pdf", "report.pdf")], { password: "history-secret-1" });

    const history = await client.get("/api/jobs?limit=2");
    assert.equal(history.status, 200);
    assert.equal(history.body.total, 3);
    assert.equal(history.body.jobs.length, 2, "the list is paged");
    assert.deepEqual(
      history.body.jobs.map((job: { tool: string }) => job.tool),
      ["protect-pdf", "unlock-pdf"],
      "newest first",
    );
    assert.equal(history.body.jobs[1].status, "failed");
    assert.equal(history.body.jobs[1].error.code, "PASSWORD_REQUIRED");
    const older = await client.get("/api/jobs?limit=2&offset=2");
    assert.equal(older.body.jobs[0].tool, "merge-pdf");
    assert.deepEqual(
      older.body.jobs[0].inputs.map((input: { name: string }) => input.name),
      ["report.pdf", "appendix.pdf"],
    );
    assert.ok(older.body.jobs[0].result.downloadUrl, "recent results can be downloaded again from the history");
    assert.ok(!JSON.stringify((await client.get("/api/jobs?limit=50")).body).includes("history-secret-1"), "passwords are not part of the history");

    const { client: stranger } = await registered(server, "stranger");
    assert.equal((await stranger.get("/api/jobs")).body.total, 0);
    assert.equal((await stranger.get(`/api/jobs/${first.id}`)).status, 404);
    assert.equal((await stranger.download(first.result.downloadUrl)).status, 404);

    // The same browser after logging out is a guest again and has no access to the account's files.
    assert.equal((await client.post("/api/auth/logout")).status, 200);
    assert.equal((await client.download(first.result.downloadUrl)).status, 404);
    assert.equal((await client.post("/api/auth/login", { email, password: GOOD_PASSWORD })).status, 200);
    assert.equal((await client.download(first.result.downloadUrl)).status, 200);
  });

  it("deletes an account together with its history and files", async () => {
    const { client, email } = await registered(server, "leaving");
    const upload = await client.upload("linearize-pdf", "report.pdf");
    const job = await client.run("linearize-pdf", [upload]);
    const directory = path.join(server.dataDir, "storage", "jobs", job.id);
    assert.ok(existsSync(directory));

    assert.equal((await client.call("DELETE", "/api/account", { password: "wrong password 123" })).status, 403);
    assert.equal((await client.get("/api/me")).body.user.email, email);
    const deleted = await client.call("DELETE", "/api/account", { password: GOOD_PASSWORD });
    assert.equal(deleted.status, 200);
    assert.ok(!existsSync(directory), "result files are removed with the account");
    assert.equal((await client.get("/api/me")).body.user, null);
    assert.equal((await client.get(`/api/jobs/${job.id}`)).status, 404);
    assert.equal((await new Client(server.url).post("/api/auth/login", { email, password: GOOD_PASSWORD })).status, 401);
    assert.equal((await new Client(server.url).post("/api/auth/register", { email, password: GOOD_PASSWORD })).status, 201, "the address is free again");
  });
});

describe("API keys (Business plan)", () => {
  it("creates keys that work without cookies, shows them once, and revokes them", async () => {
    const { client, email } = await registered(server, "api");
    const listBefore = await client.get("/api/account/api-keys");
    assert.equal(listBefore.body.apiAccess, false);
    const refused = await client.post("/api/account/api-keys", { name: "CI" });
    assert.equal(refused.status, 402);
    assert.equal(refused.body.error.detail.requiredPlan, "business");

    assert.equal(runScript(server, "scripts/set-plan.ts", [email, "business"]).status, 0);
    const created = await client.post("/api/account/api-keys", { name: "Invoice service" });
    assert.equal(created.status, 201);
    const key: string = created.body.key;
    assert.match(key, /^pl_live_[A-Za-z0-9_-]{30,}$/);

    const listed = await client.get("/api/account/api-keys");
    assert.equal(listed.body.keys.length, 1);
    assert.equal(listed.body.keys[0].name, "Invoice service");
    assert.equal(listed.body.keys[0].prefix, key.slice(0, 14));
    assert.equal(listed.body.keys[0].lastUsedAt, null);
    assert.ok(!JSON.stringify(listed.body).includes(key), "the key itself is never shown again");

    const robot = new Client(server.url, { Authorization: `Bearer ${key}` });
    const me = await robot.get("/api/me");
    assert.equal(me.body.user.email, email);
    assert.equal(me.body.limits.plan, "business");
    const first = await robot.upload("merge-pdf", "report.pdf");
    const second = await robot.upload("merge-pdf", "appendix.pdf");
    const job = await robot.run("merge-pdf", [first, second]);
    const merged = await robot.output(job);
    assert.equal(merged.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.equal(robot.cookies.size, 0, "API clients need no cookies");
    assert.equal((await client.get("/api/jobs")).body.jobs[0].id, job.id, "tasks started with a key appear in the account's history");
    assert.ok((await client.get("/api/account/api-keys")).body.keys[0].lastUsedAt > 0);
    assert.equal((await robot.post("/api/account/api-keys", { name: "self-made" })).status, 403, "a key cannot mint further keys");

    const bogus = new Client(server.url, { Authorization: "Bearer pl_live_this-key-does-not-exist-000000000000" });
    assert.equal((await bogus.get("/api/me")).status, 401);
    assert.equal((await bogus.get("/api/me")).body.error.code, "INVALID_API_KEY");

    assert.equal(runScript(server, "scripts/set-plan.ts", [email, "pro"]).status, 0);
    assert.equal((await robot.get("/api/me")).status, 403, "a key stops working when the plan no longer includes API access");
    assert.equal(runScript(server, "scripts/set-plan.ts", [email, "business"]).status, 0);
    assert.equal((await robot.get("/api/me")).status, 200);

    const revoked = await client.call("DELETE", `/api/account/api-keys/${listed.body.keys[0].id}`);
    assert.equal(revoked.status, 200);
    assert.equal((await robot.get("/api/me")).status, 401, "a revoked key stops working immediately");
    assert.equal((await client.call("DELETE", `/api/account/api-keys/${listed.body.keys[0].id}`)).status, 404);
  });
});

describe("Teams (Business plan)", () => {
  it("shares the owner's plan with team members and enforces the number of seats", async () => {
    const { client: owner, email: ownerEmail } = await registered(server, "owner", "Team Owner");
    const { client: first, email: firstEmail, id: firstId } = await registered(server, "member1");
    const { email: secondEmail } = await registered(server, "member2");
    const { email: thirdEmail } = await registered(server, "member3");

    const refused = await owner.post("/api/account/team", { email: firstEmail });
    assert.equal(refused.status, 402, "teams need the Business plan");
    assert.equal(runScript(server, "scripts/set-plan.ts", [ownerEmail, "business"]).status, 0);

    assert.equal((await owner.post("/api/account/team", { email: uniqueEmail("unregistered") })).status, 404);
    assert.equal((await owner.post("/api/account/team", { email: ownerEmail })).status, 400);
    const added = await owner.post("/api/account/team", { email: firstEmail });
    assert.equal(added.status, 201);
    assert.equal((await owner.post("/api/account/team", { email: firstEmail })).body.error.code, "ALREADY_IN_TEAM");
    assert.equal((await owner.post("/api/account/team", { email: secondEmail })).status, 201);
    const full = await owner.post("/api/account/team", { email: thirdEmail });
    assert.equal(full.status, 400);
    assert.equal(full.body.error.code, "TEAM_FULL");

    const team = await owner.get("/api/account/team");
    assert.equal(team.body.canManage, true);
    assert.equal(team.body.seats, 2);
    assert.deepEqual(team.body.team.members.map((member: { email: string }) => member.email).sort(), [firstEmail, secondEmail].sort());

    const memberView = await first.get("/api/me");
    assert.equal(memberView.body.user.plan, "business", "a member works with the team's plan");
    assert.equal(memberView.body.user.ownPlan, "free");
    assert.equal(memberView.body.limits.plan, "business");
    const membership = await first.get("/api/account/team");
    assert.equal(membership.body.memberOf.owner, ownerEmail);
    assert.equal(membership.body.canManage, false);
    assert.equal((await first.post("/api/account/api-keys", { name: "member key" })).status, 201, "members get API access through the team");

    assert.equal((await owner.call("DELETE", `/api/account/team?member=${firstId}`)).status, 200);
    assert.equal((await first.get("/api/me")).body.user.plan, "free", "a removed member returns to their own plan");
    assert.equal((await owner.call("DELETE", `/api/account/team?member=${firstId}`)).status, 404);

    const second = new Client(server.url);
    assert.equal((await second.post("/api/auth/login", { email: secondEmail, password: GOOD_PASSWORD })).status, 200);
    assert.equal((await second.get("/api/me")).body.user.plan, "business");
    assert.equal((await second.call("DELETE", "/api/account/team")).status, 200, "a member can leave");
    assert.equal((await second.get("/api/me")).body.user.plan, "free");

    assert.equal(runScript(server, "scripts/set-plan.ts", [ownerEmail, "free"]).status, 0);
    assert.equal((await owner.post("/api/account/team", { email: thirdEmail })).status, 402, "the team cannot grow once the owner's plan has ended");
  });
});

describe("Billing without a payment provider", () => {
  it("never pretends to sell a plan", async () => {
    const { client } = await registered(server, "buyer");
    const checkout = await client.post("/api/billing/checkout", { plan: "pro", interval: "month" });
    assert.equal(checkout.status, 503);
    assert.equal(checkout.body.error.code, "BILLING_DISABLED");
    assert.equal((await client.post("/api/billing/portal")).status, 503);
    const webhook = await client.raw("POST", "/api/billing/webhook", { body: JSON.stringify({ type: "checkout.session.completed" }), headers: { "Content-Type": "application/json" } });
    assert.equal(webhook.status, 503);
    await webhook.arrayBuffer();
    assert.equal((await client.get("/api/me")).body.user.plan, "free");
    assert.equal((await client.get("/api/me")).body.billing.enabled, false);
    assert.ok(sample("report.pdf").length > 0);
  });
});
