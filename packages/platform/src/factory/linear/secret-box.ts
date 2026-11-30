/**
 * AES-256-GCM sealing for third-party installation tokens at rest, with the
 * record context as additional authenticated data so a ciphertext cannot be
 * moved to another row. The format (`v1.<iv>.<tag>.<content>`, base64url) is
 * the one the Slack credential helper writes, so either can open the other's
 * values once the Slack helper moves onto this module.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretBoxError";
  }
}

function sealingKey(encoded: string): Buffer {
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) throw new SecretBoxError("Encryption key unavailable");
  return key;
}

/** Throws `SecretBoxError` when the key is not 32 bytes of canonical base64. */
export function assertSealingKey(encoded: string): void {
  sealingKey(encoded);
}

export function sealSecret(plain: string, encodedKey: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(encodedKey), iv);
  cipher.setAAD(Buffer.from(context));
  const content = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), content.toString("base64url")].join(".");
}

/** Opens a sealed value; any tampering, wrong key or wrong context throws `SecretBoxError` without details. */
export function openSecret(sealed: string, encodedKey: string, context: string): string {
  const key = sealingKey(encodedKey);
  const [version, iv, tag, content, extra] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !content || extra !== undefined) throw new SecretBoxError("Credentials unavailable");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(content, "base64url")), decipher.final()]).toString("utf8");
  } catch (error: unknown) {
    console.warn("[secret-box] open failed", error instanceof Error ? error.name : "UnknownError");
    throw new SecretBoxError("Credentials unavailable");
  }
}
