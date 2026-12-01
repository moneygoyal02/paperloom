/** Identifiers and encryption of job secrets. */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

import { getConfig } from "./config";

/** 128 random bits as 32 hex characters. Used for every public identifier. */
export function newId(): string {
  return randomBytes(16).toString("hex");
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

function secretsKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", getConfig().appSecret, Buffer.alloc(0), "paperloom/job-secrets/v1", 32));
}

/** Encrypt passwords that have to wait in the queue. AES-256-GCM, key derived from APP_SECRET. */
export function encryptSecrets(secrets: Record<string, unknown>): string | null {
  if (Object.keys(secrets).length === 0) {
    return null;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretsKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function decryptSecrets(payload: string | null): Record<string, unknown> {
  if (!payload) {
    return {};
  }
  const [version, iv, tag, body] = payload.split(".");
  if (version !== "v1" || !iv || !tag || !body) {
    throw new Error("Unreadable job secrets.");
  }
  const decipher = createDecipheriv("aes-256-gcm", secretsKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  const text = Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  return JSON.parse(text) as Record<string, unknown>;
}
