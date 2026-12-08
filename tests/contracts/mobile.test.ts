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

import { mobileFlagEnabled, parseMobileFlagOverrides, studioSessionsFromWorkspaces } from "../../packages/contracts/src/mobile.js";

describe("shared mobile helpers", () => {
  it("parses MATRIX_FLAGS and honors parents", () => {
    const values = parseMobileFlagOverrides("studio_v2,studio_v2_mobile,ws17_widgets,bogus");
    expect(mobileFlagEnabled("ws17_widgets", values)).toBe(true);
    expect(mobileFlagEnabled("ws17_widgets", { ...values, studio_v2: false })).toBe(false);
    expect(mobileFlagEnabled("studio_v2_mobile", parseMobileFlagOverrides("all,-studio_v2_mobile"))).toBe(false);
    expect(Object.keys(values)).not.toContain("bogus");
  });

  it("turns the terminal list into Studio rows and skips malformed entries", () => {
    const rows = studioSessionsFromWorkspaces("a:primary", {
      workspaces: [
        { id: "tws_1", projectId: "matrix-os", tabs: [
          { id: "tt_1", name: "fix-ci", status: "running", revision: 2, agent: { providerId: "claude" } },
          { id: "tt_2", name: "old", status: "exited", revision: 1 },
          { bad: true },
        ] },
        "junk",
      ],
    });
    expect(rows.map((r) => [r.id, r.status, r.agent, r.project])).toEqual([
      ["tws_1:tt_1", "working", "claude", "matrix-os"],
      ["tws_1:tt_2", "done", undefined, "matrix-os"],
    ]);
    expect(studioSessionsFromWorkspaces("a:primary", { nope: 1 })).toEqual([]);
  });
});

import fc2 from "fast-check";
import { NATIVE_PROMPT_COOLDOWN_MS, WEB_PROMPT_COOLDOWN_MS, pushBlockedRow, shouldShowPushPrePrompt } from "../../packages/contracts/src/mobile.js";

describe("push permission timing (MB-A7, 83.10)", () => {
  const base = { surface: "native" as const, permission: "undetermined" as const, agentStarted: true, needsYouNow: false, lastDismissedAt: null };
  it("never prompts before the first agent ran, and never once decided", () => {
    expect(shouldShowPushPrePrompt({ ...base, agentStarted: false }, 0)).toBe(false);
    expect(shouldShowPushPrePrompt(base, 0)).toBe(true);
    expect(shouldShowPushPrePrompt({ ...base, permission: "denied" }, 0)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...base, permission: "granted" }, 0)).toBe(false);
  });
  it("after Not now asks again only when something needs the user, after 7 days native and 14 days web", () => {
    const dismissed = { ...base, lastDismissedAt: 0 };
    expect(shouldShowPushPrePrompt({ ...dismissed, needsYouNow: false }, NATIVE_PROMPT_COOLDOWN_MS)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...dismissed, needsYouNow: true }, NATIVE_PROMPT_COOLDOWN_MS - 1)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...dismissed, needsYouNow: true }, NATIVE_PROMPT_COOLDOWN_MS)).toBe(true);
    expect(shouldShowPushPrePrompt({ ...dismissed, surface: "web", needsYouNow: true }, NATIVE_PROMPT_COOLDOWN_MS)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...dismissed, surface: "web", needsYouNow: true }, WEB_PROMPT_COOLDOWN_MS)).toBe(true);
  });
  it("never prompts within the cooldown (property)", () => {
    fc2.assert(fc2.property(fc2.integer({ min: 0, max: 1e12 }), fc2.integer({ min: 0, max: NATIVE_PROMPT_COOLDOWN_MS - 1 }), fc2.boolean(), (at, gap, needs) =>
      !shouldShowPushPrePrompt({ ...base, lastDismissedAt: at, needsYouNow: needs }, at + gap)));
  });
  it("gives a blocked device an honest row", () => {
    expect(pushBlockedRow("denied", "native")?.title).toBe("Turn on notifications");
    expect(pushBlockedRow("denied", "web")?.title).toBe("This browser blocks notifications");
    expect(pushBlockedRow("granted", "web")).toBeNull();
  });
});

import { childStrip, finishedChip, spawnTargets, SpawnRequestSchema, type AgentNode } from "../../packages/contracts/src/mobile.js";

describe("steer, spawn and children (MB-V4..V6)", () => {
  const node = (id: string, status: AgentNode["status"], startedAt = 0): AgentNode => ({ id, name: id, status, where: { label: "Main" }, startedAt });
  it("puts needs-you children first, caps at 6 and folds finished ones", () => {
    const strip = childStrip([node("a", "working", 1), node("b", "needs_you", 2), node("c", "done"), ...Array.from({ length: 6 }, (_, i) => node(`w${i}`, "working", 10 + i))]);
    expect(strip.cards[0]!.id).toBe("b");
    expect(strip.cards).toHaveLength(6);
    expect(strip.more).toBe(2);
    expect(finishedChip(strip.finished)).toBe("1 finished · c done");
    expect(finishedChip([])).toBeNull();
  });
  it("offers another computer only when one is online", () => {
    expect(spawnTargets(1).find((t) => t.target === "computer")).toMatchObject({ disabled: true });
    expect(spawnTargets(2).find((t) => t.target === "computer")).toMatchObject({ disabled: false });
  });
  it("spawn requests stay in the background and are idempotent by clientRequestId", () => {
    const ok = { target: "tab", harness: "claude", name: "docs", background: true, clientRequestId: "00000000-0000-4000-8000-000000000001" };
    expect(SpawnRequestSchema.safeParse(ok).success).toBe(true);
    expect(SpawnRequestSchema.safeParse({ ...ok, background: false }).success).toBe(false);
    expect(SpawnRequestSchema.safeParse({ ...ok, target: "split_right" }).success).toBe(false);
  });
});
