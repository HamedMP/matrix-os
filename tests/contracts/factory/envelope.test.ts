import { describe, expect, it } from "vitest";
import {
  createFactoryNonceCache, decodeFactoryEnvelopeHeader, encodeFactoryEnvelopeHeader, signFactoryEnvelope, verifyFactoryEnvelope,
} from "@matrix-os/contracts/factory";

const SECRET = "per-machine-secret-for-ada";
const NOW = Date.parse("2026-11-29T10:00:00Z");
const BODY = JSON.stringify({ type: "stage.cancel", stageRunId: "stg_abcdef123456", runId: null, reason: "cancelled" });
const target = { targetMachineId: "mach_ada" };
const sign = (overrides: Partial<Parameters<typeof signFactoryEnvelope>[0]> = {}) =>
  signFactoryEnvelope({ targetMachineId: "mach_ada", originSlot: "primary", type: "stage.cancel", body: BODY, secret: SECRET, now: NOW, ...overrides });

describe("factory envelopes", () => {
  it("verifies a valid signature and survives the header encoding", () => {
    const envelope = sign();
    const decoded = decodeFactoryEnvelopeHeader(encodeFactoryEnvelopeHeader(envelope));
    expect(verifyFactoryEnvelope(decoded, BODY, SECRET, NOW + 1000, createFactoryNonceCache(), target)).toEqual({ ok: true, envelope });
  });

  it("fails a tampered body, a wrong secret and a tampered field", () => {
    const envelope = sign();
    const cache = createFactoryNonceCache();
    expect(verifyFactoryEnvelope(envelope, BODY.replace("cancelled", "stalled"), SECRET, NOW, cache, target)).toEqual({ ok: false, code: "envelope_invalid" });
    expect(verifyFactoryEnvelope(envelope, BODY, "other-secret", NOW, cache, target)).toEqual({ ok: false, code: "envelope_invalid" });
    expect(verifyFactoryEnvelope({ ...envelope, type: "stage.dispatch" }, BODY, SECRET, NOW, cache, target)).toEqual({ ok: false, code: "envelope_invalid" });
    // None of the failures consumed the nonce.
    expect(verifyFactoryEnvelope(envelope, BODY, SECRET, NOW, cache, target).ok).toBe(true);
  });

  it("fails a wrong target", () => {
    expect(verifyFactoryEnvelope(sign(), BODY, SECRET, NOW, createFactoryNonceCache(), { targetMachineId: "mach_lin" }))
      .toEqual({ ok: false, code: "envelope_wrong_target" });
  });

  it("fails a timestamp 6 minutes old or ahead", () => {
    const cache = createFactoryNonceCache();
    expect(verifyFactoryEnvelope(sign({ now: NOW - 6 * 60_000 }), BODY, SECRET, NOW, cache, target)).toEqual({ ok: false, code: "envelope_expired" });
    expect(verifyFactoryEnvelope(sign({ now: NOW + 6 * 60_000 }), BODY, SECRET, NOW, cache, target)).toEqual({ ok: false, code: "envelope_expired" });
  });

  it("fails a replayed nonce", () => {
    const envelope = sign();
    const cache = createFactoryNonceCache();
    expect(verifyFactoryEnvelope(envelope, BODY, SECRET, NOW, cache, target).ok).toBe(true);
    expect(verifyFactoryEnvelope(envelope, BODY, SECRET, NOW + 1, cache, target)).toEqual({ ok: false, code: "envelope_replayed" });
  });

  it("reports missing and malformed envelopes", () => {
    const cache = createFactoryNonceCache();
    expect(verifyFactoryEnvelope(decodeFactoryEnvelopeHeader(undefined), BODY, SECRET, NOW, cache, target)).toEqual({ ok: false, code: "envelope_missing" });
    expect(verifyFactoryEnvelope(decodeFactoryEnvelopeHeader("!!notbase64json"), BODY, SECRET, NOW, cache, target)).toEqual({ ok: false, code: "envelope_invalid" });
  });

  // Fault detected: a full cache evicted a live nonce, which could then be replayed inside the window.
  it("keeps the nonce cache bounded by refusing new nonces, never evicting live ones", () => {
    const cache = createFactoryNonceCache({ max: 4, ttlMs: 1000 });
    for (let i = 0; i < 10; i++) cache.checkAndRemember(`nonce-${i}-aaaaaaaaaaaaaaa`, NOW);
    expect(cache.size).toBe(4);
    expect(cache.checkAndRemember("nonce-0-aaaaaaaaaaaaaaa", NOW)).toBe(true);
    expect(cache.checkAndRemember("nonce-9-aaaaaaaaaaaaaaa", NOW)).toBe(true);
    // Once they expire, room frees up.
    expect(cache.checkAndRemember("nonce-9-aaaaaaaaaaaaaaa", NOW + 1001)).toBe(false);
    expect(cache.size).toBe(1);
  });

  it("drops expired nonces even behind a live one", () => {
    const cache = createFactoryNonceCache({ max: 3, ttlMs: 1000 });
    cache.checkAndRemember("nonce-late-aaaaaaaaaaaaa", NOW + 5000); // clock stepped forward, then back
    cache.checkAndRemember("nonce-a-aaaaaaaaaaaaaaaa", NOW);
    cache.checkAndRemember("nonce-b-aaaaaaaaaaaaaaaa", NOW);
    expect(cache.checkAndRemember("nonce-c-aaaaaaaaaaaaaaaa", NOW + 1500)).toBe(false);
    expect(cache.size).toBe(2);
  });
});
