import type { NextRequest } from "next/server";

import { normalizeEmail } from "@/server/auth";
import { getConfig } from "@/server/config";
import { hashToken, newId, newToken } from "@/server/crypto";
import { findUserByEmail, insertPasswordReset } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, rateLimit, readJson, route } from "@/server/http";
import { mailConfigured, sendMail } from "@/server/mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RESET_MINUTES = 60;

/**
 * POST /api/auth/forgot-password { email }
 * Always answers the same way, so it cannot be used to find out who has an account.
 */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const config = getConfig();
  if (config.isProduction && !mailConfigured()) {
    throw new ApiError(503, "MAIL_NOT_CONFIGURED", "Password recovery is not available because e-mail is not configured on this server. Please contact the site administrator.");
  }
  const body = await readJson(request, 16 * 1024);
  const email = normalizeEmail(body.email);
  rateLimit("reset-account", email, 3, 60 * 60_000);

  const user = findUserByEmail(email);
  if (user) {
    const token = newToken();
    insertPasswordReset({ id: newId(), tokenHash: hashToken(token), userId: user.id, expiresAt: Date.now() + RESET_MINUTES * 60_000 });
    const link = `${config.appUrl}/reset-password?token=${encodeURIComponent(token)}`;
    await sendMail({
      to: user.email,
      subject: `Reset your ${config.appName} password`,
      text: [
        `Hello${user.name ? ` ${user.name}` : ""},`,
        "",
        `Someone asked to reset the password of your ${config.appName} account. Open this link to choose a new password:`,
        "",
        link,
        "",
        `The link works once and expires in ${RESET_MINUTES} minutes. If you did not ask for it, you can ignore this e-mail.`,
      ].join("\n"),
    });
  }
  return json({ sent: true, message: "If an account exists for that address, a reset link is on its way." });
});
