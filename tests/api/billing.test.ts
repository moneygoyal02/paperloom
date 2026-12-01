/**
 * Subscriptions. No real payment can be made in a test, and none is simulated by
 * the application either. What can be verified offline is everything on our side
 * of the provider: configuration, access control, and the webhook that turns
 * signed subscription events into plan changes.
 *
 * The secrets below are made up; signatures are computed exactly the way Stripe
 * documents them (HMAC-SHA256 over "<timestamp>.<payload>").
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { Client, GOOD_PASSWORD, registered, startServer, type TestServer } from "./harness";

const WEBHOOK_SECRET = "whsec_test_0123456789abcdef0123456789abcdef";
let server: TestServer;

before(async () => {
  server = await startServer("billing", {
    STRIPE_SECRET_KEY: "sk_test_not_a_real_key_0000000000000000",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_PRO_MONTHLY: "price_pro_monthly_test",
    STRIPE_PRICE_BUSINESS_YEARLY: "price_business_yearly_test",
    BILLING_CURRENCY: "eur",
  });
});

after(async () => {
  await server?.stop();
});

function sign(payload: string, secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)): string {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/** Deliver exactly the bytes that were signed, the way the provider does. */
async function deliverRaw(payload: string, signature: string) {
  const client = new Client(server.url);
  const response = await client.raw("POST", "/api/billing/webhook", { body: payload, headers: { "Content-Type": "application/json", "Stripe-Signature": signature } });
  return { status: response.status, body: await response.json() };
}

/** Wrap an event in the provider's envelope, sign it and deliver it. */
async function deliver(event: Record<string, unknown>) {
  const payload = JSON.stringify({ id: `evt_${randomBytes(8).toString("hex")}`, object: "event", api_version: "2025-01-27.acacia", created: Math.floor(Date.now() / 1000), livemode: false, ...event });
  return deliverRaw(payload, sign(payload));
}

function subscription(customer: string, price: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    id: "sub_test_1",
    object: "subscription",
    customer,
    status,
    metadata: {},
    current_period_end: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
    items: { object: "list", data: [{ id: "si_1", price: { id: price, recurring: { interval: price.includes("yearly") ? "year" : "month" } } }] },
    ...extra,
  };
}

describe("Billing with a payment provider configured", () => {
  it("advertises only the prices that are configured", async () => {
    const me = await new Client(server.url).get("/api/me");
    assert.equal(me.body.billing.enabled, true);
    assert.equal(me.body.billing.currency, "EUR");
    assert.deepEqual(
      me.body.billing.prices.map((price: { plan: string; interval: string }) => `${price.plan}:${price.interval}`).sort(),
      ["business:year", "pro:month"],
    );
  });

  it("requires an account and a valid choice before going to the payment page", async () => {
    const guest = new Client(server.url);
    assert.equal((await guest.post("/api/billing/checkout", { plan: "pro", interval: "month" })).status, 401);
    const { client } = await registered(server, "checkout");
    assert.equal((await client.post("/api/billing/checkout", { plan: "platinum", interval: "month" })).status, 400);
    const unavailable = await client.post("/api/billing/checkout", { plan: "pro", interval: "year" });
    assert.equal(unavailable.status, 400);
    assert.equal(unavailable.body.error.code, "PRICE_NOT_CONFIGURED");
    assert.equal((await client.post("/api/billing/portal")).body.error.code, "NO_SUBSCRIPTION");

    // With made-up credentials the provider refuses the request (or cannot be reached).
    // Either way the user gets a clear error, no payment page, and no change of plan.
    const attempt = await client.post("/api/billing/checkout", { plan: "pro", interval: "month" });
    assert.equal(attempt.status, 502);
    assert.equal(attempt.body.error.code, "BILLING_ERROR");
    assert.equal(attempt.body.url, undefined);
    assert.equal((await client.get("/api/me")).body.user.plan, "free", "a failed checkout never changes the plan");
  });

  it("rejects webhooks without a valid signature", async () => {
    const { client, id } = await registered(server, "forged");
    const event = { type: "checkout.session.completed", data: { object: { id: "cs_1", object: "checkout.session", client_reference_id: id, customer: "cus_forged", subscription: "sub_forged", payment_status: "paid", metadata: { plan: "business", interval: "year" } } } };
    const payload = JSON.stringify({ id: "evt_forged", object: "event", ...event });

    const unsigned = await new Client(server.url).call("POST", "/api/billing/webhook", JSON.parse(payload));
    assert.equal(unsigned.status, 400);
    assert.equal(unsigned.body.error.code, "INVALID_SIGNATURE");
    assert.equal((await deliverRaw(payload, sign(payload, "whsec_some_other_secret"))).status, 400);
    assert.equal((await deliverRaw(payload, sign(payload, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600))).status, 400, "an old signature (replay) is refused");
    assert.equal((await deliverRaw(payload.replace("business", "pro"), sign(payload))).status, 400, "a body that was changed after signing is refused");
    assert.equal((await client.get("/api/me")).body.user.plan, "free", "forged events change nothing");
  });

  it("turns a completed checkout into a paid plan, once", async () => {
    const { client, id } = await registered(server, "paid");
    const event = {
      id: `evt_${randomBytes(8).toString("hex")}`,
      object: "event",
      type: "checkout.session.completed",
      data: { object: { id: "cs_test_1", object: "checkout.session", client_reference_id: id, customer: "cus_paid_1", subscription: "sub_paid_1", payment_status: "paid", metadata: { userId: id, plan: "pro", interval: "month" } } },
    };
    const payload = JSON.stringify(event);
    const first = await deliverRaw(payload, sign(payload));
    assert.equal(first.status, 200);
    assert.equal(first.body.handled, true);
    const me = await client.get("/api/me");
    assert.equal(me.body.user.plan, "pro");
    assert.equal(me.body.user.planSource, "stripe");
    assert.equal(me.body.user.planInterval, "month");
    assert.equal(me.body.limits.plan, "pro");

    const retry = await deliverRaw(payload, sign(payload));
    assert.equal(retry.status, 200, "the provider's retries are acknowledged");
    assert.equal(retry.body.duplicate, true);
    assert.equal(retry.body.handled, false);
  });

  it("follows the subscription: upgrade, failed payment, cancellation", async () => {
    const { client, id } = await registered(server, "lifecycle");
    const customer = `cus_${randomBytes(6).toString("hex")}`;
    const started = await deliver({ type: "checkout.session.completed", data: { object: { id: "cs_2", object: "checkout.session", client_reference_id: id, customer, subscription: "sub_test_1", payment_status: "paid", metadata: { plan: "pro", interval: "month" } } } });
    assert.equal(started.body.handled, true);
    assert.equal((await client.get("/api/me")).body.user.plan, "pro");

    const upgraded = await deliver({ type: "customer.subscription.updated", data: { object: subscription(customer, "price_business_yearly_test", "active") } });
    assert.equal(upgraded.body.handled, true);
    let user = (await client.get("/api/me")).body.user;
    assert.equal(user.plan, "business");
    assert.equal(user.planInterval, "year");
    assert.equal(user.subscriptionStatus, "active");
    assert.ok(user.planRenewsAt > Date.now(), "the end of the paid period is recorded");
    assert.equal((await client.get("/api/account/api-keys")).body.apiAccess, true, "Business features switch on with the plan");

    const blocked = await client.call("DELETE", "/api/account", { password: GOOD_PASSWORD });
    assert.equal(blocked.status, 409, "an account with a running subscription cannot be deleted by accident");
    assert.equal(blocked.body.error.code, "ACTIVE_SUBSCRIPTION");

    await deliver({ type: "customer.subscription.updated", data: { object: subscription(customer, "price_business_yearly_test", "past_due") } });
    user = (await client.get("/api/me")).body.user;
    assert.equal(user.plan, "business", "a failed renewal keeps the plan while the provider retries the charge");
    assert.equal(user.subscriptionStatus, "past_due");

    await deliver({ type: "customer.subscription.updated", data: { object: subscription(customer, "price_business_yearly_test", "unpaid") } });
    assert.equal((await client.get("/api/me")).body.user.plan, "free", "an unpaid subscription loses the plan");

    await deliver({ type: "customer.subscription.updated", data: { object: subscription(customer, "price_pro_monthly_test", "active") } });
    assert.equal((await client.get("/api/me")).body.user.plan, "pro");
    const cancelled = await deliver({ type: "customer.subscription.deleted", data: { object: subscription(customer, "price_pro_monthly_test", "canceled") } });
    assert.equal(cancelled.body.handled, true);
    user = (await client.get("/api/me")).body.user;
    assert.equal(user.plan, "free");
    assert.equal(user.planSource, "default");
    assert.equal(user.planRenewsAt, null);
    assert.equal((await client.call("DELETE", "/api/account", { password: GOOD_PASSWORD })).status, 200, "after cancelling, the account can be deleted");
  });

  it("ignores events for unknown customers and unknown prices", async () => {
    const stranger = await deliver({ type: "customer.subscription.updated", data: { object: subscription("cus_nobody", "price_pro_monthly_test", "active") } });
    assert.equal(stranger.status, 200);
    assert.equal(stranger.body.handled, false);
    const irrelevant = await deliver({ type: "invoice.created", data: { object: { id: "in_1", object: "invoice" } } });
    assert.equal(irrelevant.body.handled, false);

    const { client, id } = await registered(server, "oddprice");
    const customer = `cus_${randomBytes(6).toString("hex")}`;
    await deliver({ type: "checkout.session.completed", data: { object: { id: "cs_3", object: "checkout.session", client_reference_id: id, customer, subscription: "sub_x", payment_status: "unpaid", metadata: { plan: "business", interval: "year" } } } });
    assert.equal((await client.get("/api/me")).body.user.plan, "free", "an unpaid checkout grants nothing");
    await deliver({ type: "customer.subscription.updated", data: { object: subscription(customer, "price_from_another_product", "active") } });
    assert.equal((await client.get("/api/me")).body.user.plan, "free", "a price that maps to no plan grants nothing");
  });
});
