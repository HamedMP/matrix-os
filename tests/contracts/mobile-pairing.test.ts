import { describe, expect, it } from "vitest";

import {
  EnrollmentLookupSchema,
  enrollmentDecisionBody,
  MATRIX_NETWORK_CONSENT,
  needsNetworkConsent,
  networkConsentRequired,
  OWN_TAILSCALE_HINT,
  formatPairingCode,
  normalizePairingCode,
  pairingQrCode,
  pairingSummary,
} from "../../packages/contracts/src/mobile.js";

const lookup = {
  userCode: "K7M4-P9Q2",
  hostname: "old-thinkpad",
  os: "Ubuntu 24.04",
  arch: "x86_64",
  cpus: 4,
  ramGb: 8,
  diskFreeGb: 142,
  nonRoot: true,
  footprint: "lightweight",
  transport: "tailscale",
  endpointHint: "100.88.14.9",
  fingerprint: "SHA256:9f8a…4c21",
  requesterPrefix: "82.114.22.0/24",
  requestedAt: "2026-12-08T19:00:00.000Z",
  expiresAt: "2026-12-08T19:15:00.000Z",
};

describe("M19 pairing codes (spec 2798 §5.2)", () => {
  it("accepts the 8-character code typed any way and shows it as XXXX-XXXX", () => {
    expect(normalizePairingCode(" k7m4 p9q2 ")).toBe("K7M4P9Q2");
    expect(normalizePairingCode("K7M4-P9Q2")).toBe("K7M4P9Q2");
    expect(formatPairingCode("K7M4P9Q2")).toBe("K7M4-P9Q2");
    expect(formatPairingCode("K7M")).toBe("K7M");
  });

  it("rejects anything that is not 8 letters or digits", () => {
    expect(normalizePairingCode("K7M4-P9Q")).toBeNull();
    expect(normalizePairingCode("K7M4-P9Q2X")).toBeNull();
    expect(normalizePairingCode("K7M4_P9Q!")).toBeNull();
  });

  it("reads a code only from a Matrix pairing link, never from another origin (M19.1)", () => {
    expect(pairingQrCode("https://app.matrix-os.com/pair?code=K7M4-P9Q2&s=opaque")).toBe("K7M4P9Q2");
    expect(pairingQrCode("matrixos://pair?code=k7m4p9q2")).toBe("K7M4P9Q2");
    expect(pairingQrCode("https://evil.example/pair?code=K7M4-P9Q2")).toBeNull();
    expect(pairingQrCode("https://app.matrix-os.com/other?code=K7M4-P9Q2")).toBeNull();
    expect(pairingQrCode("not a url")).toBeNull();
  });
});

describe("M19.2 approve card", () => {
  it("parses the lookup and lists what the owner checks before approving", () => {
    const parsed = EnrollmentLookupSchema.parse(lookup);
    expect(pairingSummary(parsed)).toEqual([
      { label: "Mode", value: "Compute node · Free" },
      { label: "System", value: "Ubuntu 24.04 · x86_64 · non-root" },
      { label: "Hardware", value: "4c · 8 GB RAM · 142 GB free" },
      { label: "Reachability", value: "Tailscale · 100.88.14.9" },
      { label: "Host key", value: "SHA256:9f8a…4c21" },
      { label: "Requested from", value: "82.114.22.0/24" },
    ]);
  });

  it("still shows a request from a CLI that does not report its CPU count (WS-15 9838b27392)", () => {
    const { cpus: _cpus, ...withoutCpus } = lookup;
    const parsed = EnrollmentLookupSchema.parse(withoutCpus);
    expect(pairingSummary(parsed).find((row) => row.label === "Hardware")?.value).toBe("8 GB RAM · 142 GB free");
  });

  it("refuses a lookup that would run as root or carries unexpected fields", () => {
    expect(EnrollmentLookupSchema.safeParse({ ...lookup, extra: 1 }).success).toBe(false);
    expect(pairingSummary(EnrollmentLookupSchema.parse({ ...lookup, nonRoot: false }))[1]?.value).toBe("Ubuntu 24.04 · x86_64 · runs as root");
  });
});

describe("M19.2 Matrix network consent (WS-15 agreement 2026-12-09)", () => {
  it("accepts the managed network mode and nothing else", () => {
    expect(EnrollmentLookupSchema.parse({ ...lookup, networkMode: "matrix_headscale" }).networkMode).toBe("matrix_headscale");
    expect(EnrollmentLookupSchema.safeParse({ ...lookup, networkMode: "tailscale" }).success).toBe(false);
  });

  it("asks for consent only on a managed request and sends networkMode only with it", () => {
    const managed = { networkMode: "matrix_headscale" as const };
    expect(needsNetworkConsent(managed)).toBe(true);
    expect(needsNetworkConsent({})).toBe(false);
    expect(enrollmentDecisionBody("ABCD2345", "approve", managed, true)).toEqual({ userCode: "ABCD2345", networkMode: "matrix_headscale" });
    expect(enrollmentDecisionBody("ABCD2345", "approve", {}, true)).toEqual({ userCode: "ABCD2345" });
    expect(enrollmentDecisionBody("ABCD2345", "deny", managed, true)).toEqual({ userCode: "ABCD2345" });
    expect(MATRIX_NETWORK_CONSENT).toBe("Connect this computer to your Matrix network so it can reach your other computers.");
  });
});

describe("M19.2 optional Matrix network offer (WS-15 c147f79c6d)", () => {
  it("carries networkModeRequired and makes consent optional only when it is false", () => {
    const offered = EnrollmentLookupSchema.parse({ ...lookup, networkMode: "matrix_headscale", networkModeRequired: false });
    expect(needsNetworkConsent(offered)).toBe(true);
    expect(networkConsentRequired(offered)).toBe(false);
    expect(networkConsentRequired({ networkMode: "matrix_headscale" })).toBe(true);
    expect(networkConsentRequired({ networkMode: "matrix_headscale", networkModeRequired: true })).toBe(true);
    expect(networkConsentRequired({})).toBe(false);
    expect(enrollmentDecisionBody("ABCD2345", "approve", offered, false)).toEqual({ userCode: "ABCD2345" });
    expect(OWN_TAILSCALE_HINT).toBe("Leave this off to keep it on your own Tailscale.");
  });
});
