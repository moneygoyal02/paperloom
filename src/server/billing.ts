/**
 * Subscriptions through Stripe.
 *
 * Billing is off until STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and at least one
 * price id are configured. While it is off every entry point answers
 * BILLING_DISABLED; no payment is ever simulated.
 */
import type Stripe from "stripe";

import { billingEnabled, getConfig } from "./config";
import { findUserById, findUserByStripeCustomer, recordBillingEvent, updateUser, type UserRow } from "./db/records";
import { ApiError } from "./http";

type PaidPlan = "pro" | "business";
type Interval = "month" | "year";

const globalStore = globalThis as unknown as { __paperloomStripe?: Stripe };

async function stripeClient(): Promise<Stripe> {
  const config = getConfig();
  if (!billingEnabled(config)) {
    throw new ApiError(503, "BILLING_DISABLED", "Online payments are not enabled on this server.");
  }
  if (!globalStore.__paperloomStripe) {
    const StripeConstructor = (await import("stripe")).default;
    globalStore.__paperloomStripe = new StripeConstructor(config.stripe.secretKey as string);
  }
  return globalStore.__paperloomStripe;
}

/** Run a call to the payment provider; its failures become one clear error instead of a generic 500. */
async function withProvider<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    console.error("[billing] the payment provider rejected a request:", error instanceof Error ? error.message : error);
    throw new ApiError(502, "BILLING_ERROR", "The payment provider could not be reached or rejected the request. Please try again later.");
  }
}

export function availablePrices(): Array<{ plan: PaidPlan; interval: Interval }> {
  const prices = getConfig().stripe.prices;
  return (Object.keys(prices) as string[])
    .filter((key) => Boolean(prices[key]))
    .map((key) => {
      const [plan, interval] = key.split(":");
      return { plan: plan as PaidPlan, interval: interval as Interval };
    });
}

export async function createCheckoutUrl(user: UserRow, plan: unknown, interval: unknown): Promise<string> {
  const stripe = await stripeClient();
  const config = getConfig();
  if ((plan !== "pro" && plan !== "business") || (interval !== "month" && interval !== "year")) {
    throw new ApiError(400, "INVALID_REQUEST", "Choose a plan and a billing period.");
  }
  const price = config.stripe.prices[`${plan}:${interval}`];
  if (!price) {
    throw new ApiError(400, "PRICE_NOT_CONFIGURED", "This plan is not available for purchase yet.");
  }
  const session = await withProvider(() =>
    stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price, quantity: 1 }],
      success_url: `${config.appUrl}/account?billing=success`,
      cancel_url: `${config.appUrl}/pricing?billing=cancelled`,
      client_reference_id: user.id,
      ...(user.stripe_customer_id ? { customer: user.stripe_customer_id } : { customer_email: user.email }),
      allow_promotion_codes: true,
      metadata: { userId: user.id, plan, interval },
      subscription_data: { metadata: { userId: user.id, plan } },
    }),
  );
  if (!session.url) {
    throw new ApiError(502, "BILLING_ERROR", "The payment page could not be created. Please try again.");
  }
  return session.url;
}

export async function createPortalUrl(user: UserRow): Promise<string> {
  const stripe = await stripeClient();
  if (!user.stripe_customer_id) {
    throw new ApiError(400, "NO_SUBSCRIPTION", "There is no subscription to manage on this account.");
  }
  const customer = user.stripe_customer_id;
  const session = await withProvider(() => stripe.billingPortal.sessions.create({ customer, return_url: `${getConfig().appUrl}/account` }));
  return session.url;
}

function planForPrice(priceId: string | undefined): { plan: PaidPlan; interval: Interval } | null {
  const prices = getConfig().stripe.prices;
  for (const [key, value] of Object.entries(prices)) {
    if (value && value === priceId) {
      const [plan, interval] = key.split(":");
      return { plan: plan as PaidPlan, interval: interval as Interval };
    }
  }
  return null;
}

function applySubscription(user: UserRow, subscription: Stripe.Subscription): void {
  const item = subscription.items?.data?.[0];
  const mapped = planForPrice(item?.price?.id);
  const metadataPlan = subscription.metadata?.plan;
  const plan: PaidPlan | null = mapped?.plan ?? (metadataPlan === "pro" || metadataPlan === "business" ? metadataPlan : null);
  const entitled = ["active", "trialing", "past_due"].includes(subscription.status) && plan !== null;
  // Newer API versions report the period on the subscription item instead of the subscription.
  const periodEnd = (subscription as unknown as { current_period_end?: number }).current_period_end ?? (item as unknown as { current_period_end?: number } | undefined)?.current_period_end ?? null;
  updateUser(user.id, {
    plan: entitled && plan ? plan : "free",
    plan_source: entitled ? "stripe" : "default",
    plan_interval: entitled ? (mapped?.interval ?? (item?.price?.recurring?.interval === "year" ? "year" : "month")) : null,
    plan_renews_at: entitled && periodEnd ? periodEnd * 1000 : null,
    stripe_subscription_id: subscription.id,
    subscription_status: subscription.status,
    stripe_customer_id: typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id,
  });
}

/** Verify and apply a Stripe webhook. Returns what happened, for logging and tests. */
export async function handleWebhook(rawBody: string, signature: string | null): Promise<{ handled: boolean; type: string; duplicate?: boolean }> {
  const stripe = await stripeClient();
  const config = getConfig();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature ?? "", config.stripe.webhookSecret as string);
  } catch {
    throw new ApiError(400, "INVALID_SIGNATURE", "The webhook signature is not valid.");
  }
  if (!recordBillingEvent(event.id, event.type)) {
    return { handled: false, type: event.type, duplicate: true };
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    const user = session.client_reference_id ? findUserById(session.client_reference_id) : undefined;
    if (!user) {
      return { handled: false, type: event.type };
    }
    const plan = session.metadata?.plan;
    const interval = session.metadata?.interval;
    updateUser(user.id, {
      stripe_customer_id: typeof session.customer === "string" ? session.customer : (session.customer?.id ?? user.stripe_customer_id),
      stripe_subscription_id: typeof session.subscription === "string" ? session.subscription : (session.subscription?.id ?? null),
      ...(session.payment_status !== "unpaid" && (plan === "pro" || plan === "business")
        ? { plan, plan_source: "stripe" as const, plan_interval: interval === "year" ? ("year" as const) : ("month" as const), subscription_status: "active" }
        : {}),
    });
    return { handled: true, type: event.type };
  }

  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscription = event.data.object as Stripe.Subscription;
    const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
    const user = findUserByStripeCustomer(customerId) ?? (subscription.metadata?.userId ? findUserById(subscription.metadata.userId) : undefined);
    if (!user) {
      return { handled: false, type: event.type };
    }
    if (event.type === "customer.subscription.deleted") {
      updateUser(user.id, { plan: "free", plan_source: "default", plan_interval: null, plan_renews_at: null, subscription_status: "canceled" });
    } else {
      applySubscription(user, subscription);
    }
    return { handled: true, type: event.type };
  }
  return { handled: false, type: event.type };
}
