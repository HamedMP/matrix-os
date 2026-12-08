import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  MobileActionRequestSchema,
  MobileActionResultSchema,
  MobileCapabilitiesRequestSchema,
  PushApprovalPayloadSchema,
  mobileActionProofMessage,
} from "../../packages/contracts/src/mobile.js";

const b64 = "A".repeat(43);

describe("mobile contracts (spec 2794 §5)", () => {
  it("accepts a well-formed action request and rejects extras", () => {
    const request = { token: b64, decision: "approve", clientRequestId: "00000000-0000-4000-8000-000000000001", issuedAt: 1, proof: b64 };
    expect(MobileActionRequestSchema.parse(request)).toEqual(request);
    expect(MobileActionRequestSchema.safeParse({ ...request, approvalId: "x" }).success).toBe(false);
    expect(MobileActionRequestSchema.safeParse({ ...request, decision: "allow_session" }).success).toBe(false);
    expect(MobileActionRequestSchema.safeParse({ ...request, token: "short" }).success).toBe(false);
  });

  it("caps capabilities at 8 known values", () => {
    const base = { pushTokenHash: "a".repeat(64), appBuild: "58.1", deviceSecret: b64 };
    expect(MobileCapabilitiesRequestSchema.safeParse({ ...base, capabilities: ["actions_v1"] }).success).toBe(true);
    expect(MobileCapabilitiesRequestSchema.safeParse({ ...base, capabilities: ["root"] }).success).toBe(false);
    expect(MobileCapabilitiesRequestSchema.safeParse({ ...base, capabilities: Array(9).fill("actions_v1") }).success).toBe(false);
  });

  it("round-trips results and payloads (property)", () => {
    fc.assert(fc.property(
      fc.oneof(
        fc.constant({ result: "applied" as const }),
        fc.constant({ result: "expired" as const }),
        fc.constantFrom("approve" as const, "deny" as const).map((decision) => ({ result: "already_decided" as const, decision })),
      ),
      (result) => JSON.stringify(MobileActionResultSchema.parse(JSON.parse(JSON.stringify(result)))) === JSON.stringify(result),
    ));
    fc.assert(fc.property(fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 0, max: 1e9 }), (diffLines, revision) => {
      const payload = { v: 1 as const, approvalId: "apr_1", revision, actionToken: b64, diffLines };
      return PushApprovalPayloadSchema.parse(JSON.parse(JSON.stringify(payload))).diffLines === diffLines;
    }));
  });

  it("binds every field into the proof message", () => {
    const a = mobileActionProofMessage("h", "approve", "id", 1);
    expect(a).not.toBe(mobileActionProofMessage("h", "deny", "id", 1));
    expect(a).not.toBe(mobileActionProofMessage("h", "approve", "id", 2));
    expect(a).not.toBe(mobileActionProofMessage("h2", "approve", "id", 1));
  });
});
