/**
 * Signed delivery envelope (spec 2730 "Employee computer isolation"). The
 * platform relay signs every forwarded message with the TARGET computer's
 * per-machine secret; the target's deliver route verifies target, window,
 * signature and nonce before reading the body. Node only (`node:crypto`):
 * browser code imports `@matrix-os/contracts/factory/client` instead.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "../primitives.js";
import { FACTORY_LIMITS } from "./records.js";

/** Header that carries the envelope as base64url JSON next to the raw body. */
export const FACTORY_ENVELOPE_HEADER = "x-matrix-factory-envelope";
const SIGNING_PREFIX = "matrix.factory.envelope.v1";

export const FactoryEnvelopeSchema = z.strictObject({
  v: z.literal(1),
  targetMachineId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  originSlot: MatrixComputerRuntimeSlotSchema,
  type: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
  bodySha256: z.string().regex(/^[a-f0-9]{64}$/),
  /** Milliseconds since the epoch at signing. */
  timestamp: z.number().int().positive(),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
export type FactoryEnvelope = z.infer<typeof FactoryEnvelopeSchema>;

export type FactoryEnvelopeFailure =
  | "envelope_missing" | "envelope_invalid" | "envelope_expired" | "envelope_replayed" | "envelope_wrong_target";

/** Remembers nonces seen inside the window; bounded LRU (4096) with TTL. */
export interface FactoryNonceCache {
  /** Record the nonce; true when it was already seen and has not expired, or the cache is full of live nonces (fail closed). */
  checkAndRemember(nonce: string, now: number): boolean;
  readonly size: number;
  clear(): void;
}

export function createFactoryNonceCache(options: { max?: number; ttlMs?: number } = {}): FactoryNonceCache {
  const max = options.max ?? FACTORY_LIMITS.nonceCacheSize;
  // Twice the window: a nonce cannot come back while its timestamp is still acceptable.
  const ttlMs = options.ttlMs ?? FACTORY_LIMITS.envelopeWindowMs * 2;
  const seen = new Map<string, number>();
  return {
    checkAndRemember(nonce, now) {
      const expiresAt = seen.get(nonce);
      if (expiresAt !== undefined && expiresAt > now) return true;
      seen.delete(nonce);
      // Entries share one TTL, so the oldest expire first; drop every expired one at the front.
      for (const [key, expiry] of seen) {
        if (expiry > now) break;
        seen.delete(key);
      }
      if (seen.size >= max) {
        // A clock step can leave expired entries behind live ones: sweep them all once.
        for (const [key, expiry] of seen) if (expiry <= now) seen.delete(key);
        // Still full of live nonces: fail closed. Evicting one would let it be replayed inside the window.
        if (seen.size >= max) return true;
      }
      seen.set(nonce, now + ttlMs);
      return false;
    },
    get size() {
      return seen.size;
    },
    clear() {
      seen.clear();
    },
  };
}

export function sha256Hex(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

function signingInput(envelope: Omit<FactoryEnvelope, "signature">): string {
  return [SIGNING_PREFIX, envelope.targetMachineId, envelope.originSlot, envelope.type, envelope.bodySha256, envelope.timestamp, envelope.nonce].join("\n");
}

function hmac(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input, "utf8").digest("hex");
}

export interface SignFactoryEnvelopeInput {
  targetMachineId: string;
  originSlot: string;
  /** The relay message `type`. */
  type: string;
  /** The exact serialized body that will be sent. */
  body: string;
  /** The target computer's per-machine relay secret. */
  secret: string;
  now: number;
  nonce?: string;
}

export function signFactoryEnvelope(input: SignFactoryEnvelopeInput): FactoryEnvelope {
  if (!input.secret) throw new Error("Factory envelope secret is missing");
  const unsigned = {
    v: 1 as const,
    targetMachineId: input.targetMachineId,
    originSlot: input.originSlot,
    type: input.type,
    bodySha256: sha256Hex(input.body),
    timestamp: Math.trunc(input.now),
    nonce: input.nonce ?? randomBytes(18).toString("base64url"),
  };
  return FactoryEnvelopeSchema.parse({ ...unsigned, signature: hmac(input.secret, signingInput(unsigned)) });
}

/**
 * Verify an envelope for this computer. Order: shape, target, window,
 * signature (constant time, covers body hash), then nonce, which is recorded
 * only once everything else passed so forged envelopes cannot fill the cache.
 */
export function verifyFactoryEnvelope(
  envelope: unknown,
  body: string,
  secret: string,
  now: number,
  nonceCache: FactoryNonceCache,
  expected: { targetMachineId: string },
): { ok: true; envelope: FactoryEnvelope } | { ok: false; code: FactoryEnvelopeFailure } {
  if (envelope === undefined || envelope === null) return { ok: false, code: "envelope_missing" };
  const parsed = FactoryEnvelopeSchema.safeParse(envelope);
  if (!parsed.success || !secret) return { ok: false, code: "envelope_invalid" };
  const value = parsed.data;
  if (value.targetMachineId !== expected.targetMachineId) return { ok: false, code: "envelope_wrong_target" };
  if (Math.abs(now - value.timestamp) > FACTORY_LIMITS.envelopeWindowMs) return { ok: false, code: "envelope_expired" };
  const { signature, ...unsigned } = value;
  const expectedSignature = Buffer.from(hmac(secret, signingInput(unsigned)), "hex");
  const given = Buffer.from(signature, "hex");
  if (given.length !== expectedSignature.length || !timingSafeEqual(given, expectedSignature)) return { ok: false, code: "envelope_invalid" };
  if (sha256Hex(body) !== value.bodySha256) return { ok: false, code: "envelope_invalid" };
  if (nonceCache.checkAndRemember(value.nonce, now)) return { ok: false, code: "envelope_replayed" };
  return { ok: true, envelope: value };
}

export function encodeFactoryEnvelopeHeader(envelope: FactoryEnvelope): string {
  return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
}

/** The header value as an untrusted object, or undefined when absent or not decodable. */
export function decodeFactoryEnvelopeHeader(value: string | null | undefined): unknown {
  if (!value || value.length > 2048) return undefined;
  try {
    return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) return { malformed: true };
    throw error;
  }
}
