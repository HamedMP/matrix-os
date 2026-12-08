import { createHash, hkdfSync } from "node:crypto";
import { decryptWhatsAppPayload } from "../whatsapp/crypto.js";

const PREVIOUS_KEY_LIMIT = 4;
export type MessagingPayloadKeys = Buffer | { current: Buffer; previous?: Buffer[] };

/** Retain the derived key when an explicit key replaces it. The derivation is specific to the queue. */
export function resolveMessagingPayloadKeys(env: NodeJS.ProcessEnv, secret: string, purpose: string) {
  const decode = (value: string | undefined) => {
    const key = value ? Buffer.from(value.trim(), "base64") : null;
    return key?.length === 32 ? key : null;
  };
  const derived = secret.length >= 32 ? Buffer.from(hkdfSync("sha256", Buffer.from(secret), Buffer.alloc(0), purpose, 32)) : null;
  const current = decode(env.MESSAGING_PAYLOAD_KEY) ?? derived;
  if (!current) return null;
  const listed = (env.MESSAGING_PAYLOAD_KEY_PREVIOUS ?? "").split(",").slice(0, PREVIOUS_KEY_LIMIT).flatMap((value) => decode(value) ?? []);
  const previous = [...listed, ...(derived ? [derived] : [])].filter((key) => !key.equals(current)).slice(0, PREVIOUS_KEY_LIMIT);
  return { current, previous };
}

/** Keep the same fingerprint format for rows already written by the notification outbox. */
export const messagingPayloadKeyId = (key: Buffer) =>
  createHash("sha256").update("matrix-rabbit-outbox-key-id\0").update(key).digest("hex").slice(0, 16);

export function createMessagingPayloadKeyRing(keys: MessagingPayloadKeys) {
  const current = Buffer.isBuffer(keys) ? keys : keys.current;
  const keyId = messagingPayloadKeyId(current);
  const previous = Buffer.isBuffer(keys) ? [] : (keys.previous ?? []).slice(0, PREVIOUS_KEY_LIMIT);
  const ring = [{ id: keyId, key: current }, ...previous.map((key) => ({ id: messagingPayloadKeyId(key), key }))];

  function open(cipher: string, storedKeyId: string | null): Record<string, unknown> | null {
    for (const candidate of ring) {
      // Only pre-key-ID rows need trial decryption.
      if (storedKeyId !== null && candidate.id !== storedKeyId) continue;
      try { return decryptWhatsAppPayload(cipher, candidate.key); }
      catch (error: unknown) {
        // Authentication and payload parsing failures leave the ciphertext unreadable.
        if (!(error instanceof Error)) throw error;
      }
    }
    return null;
  }
  return { current, keyId, open };
}
