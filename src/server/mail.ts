/** Outgoing e-mail. Real delivery needs SMTP_URL; nothing is ever pretended to be sent. */
import { getConfig } from "./config";
import { ApiError } from "./http";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export function mailConfigured(): boolean {
  return Boolean(getConfig().mail.url);
}

export async function sendMail(message: MailMessage): Promise<{ delivered: boolean }> {
  const config = getConfig();
  if (!config.mail.url) {
    if (config.isProduction) {
      throw new ApiError(503, "MAIL_NOT_CONFIGURED", "E-mail is not configured on this server, so this message cannot be sent. Please contact the site administrator.");
    }
    // Development convenience: show the message to the developer instead of sending it.
    console.info(`\n[mail] SMTP_URL is not set, so this e-mail was NOT sent. Development preview:\n  To: ${message.to}\n  Subject: ${message.subject}\n\n${message.text}\n`);
    return { delivered: false };
  }
  const nodemailer = (await import("nodemailer")).default;
  const transport = nodemailer.createTransport(config.mail.url);
  try {
    await transport.sendMail({ from: config.mail.from, to: message.to, subject: message.subject, text: message.text });
  } catch (error) {
    console.error("[mail] delivery failed:", error instanceof Error ? error.message : error);
    throw new ApiError(502, "MAIL_FAILED", "The e-mail could not be sent right now. Please try again in a few minutes.");
  } finally {
    transport.close();
  }
  return { delivered: true };
}
