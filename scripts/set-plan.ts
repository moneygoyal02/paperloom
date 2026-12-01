/**
 * Sets a user's plan by hand: `npm run user:set-plan -- person@example.com pro`.
 * Useful for comped accounts and for installations that do not use online billing.
 */
import "./env";

import { findUserByEmail, updateUser } from "../src/server/db/records";

const [email, plan] = process.argv.slice(2);
if (!email || !["free", "pro", "business"].includes(plan ?? "")) {
  console.error("Usage: npm run user:set-plan -- <email> <free|pro|business>");
  process.exit(1);
}
const user = findUserByEmail(email);
if (!user) {
  console.error(`No account uses the address ${email}.`);
  process.exit(1);
}
updateUser(user.id, { plan: plan as "free" | "pro" | "business", plan_source: plan === "free" ? "default" : "manual" });
console.info(`${user.email} is now on the ${plan} plan.`);
