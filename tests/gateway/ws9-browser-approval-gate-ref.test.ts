import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserApprovalControl } from "../../packages/gateway/src/chat/browser-approval-control.js";
import type { SharedBrowserBinding } from "../../packages/gateway/src/shared-browser/broker.js";

/**
 * Section 84 answers §3: with a ledger run, the section-84 gate is the only human decision point. When the
 * broker passes the gate's decision reference, the Chat approval control skips only its own prompt; its lease,
 * owner and digest-bound reservation still apply. A missing, malformed or mismatched reference still prompts.
 */
const binding: SharedBrowserBinding = { ownerId: "owner", chatId: "chat", runId: "run", harness: "codex" };
const action = { action: "click", observationId: "o1", ref: "r1" } as const;
const digest = (value: unknown) => createHash("sha256").update(`matrix-browser-action:v1\0${JSON.stringify(value)}`).digest("hex");
const controls: ReturnType<typeof createBrowserApprovalControl>[] = [];
afterEach(async () => { await Promise.all(controls.splice(0).map((control) => control.close())); });

function setup() {
  const authority = { reserve: vi.fn(async () => {}), activeGrant: vi.fn(async () => null), consumeGrant: vi.fn(async () => {}), consume: vi.fn(async () => {}),
    invalidateLease: vi.fn(async () => {}), cancelChallenge: vi.fn(async () => {}), decide: vi.fn(), revoke: vi.fn() };
  const control = createBrowserApprovalControl({ authority: authority as never, handle: "pv-test", runtimeSlot: "pv-test", ownerId: "owner" });
  controls.push(control);
  const publish = vi.fn(async () => {});
  const controller = new AbortController();
  const registration = control.registerRun({ binding, signal: controller.signal, publish });
  return { control, authority, publish, controller, registration };
}

describe("one prompt: the section-84 gate's decision reference", () => {
  it("skips only the Chat prompt for the exact action the gate allowed", async () => {
    const s = setup();
    await s.control.authorizeAction({ binding, action, signal: s.controller.signal,
      gateDecision: { verdict: "allow", actionDigest: digest(action), approvalId: "apr_0b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6" } });
    expect(s.publish).not.toHaveBeenCalled();
    // The digest-bound reservation still runs, and is released after.
    expect(s.authority.reserve).toHaveBeenCalledOnce();
    expect(s.authority.cancelChallenge).toHaveBeenCalledOnce();
  });

  it("accepts a gate allow without an approval (a harmless step or a chat grant)", async () => {
    const s = setup();
    await s.control.authorizeAction({ binding, action, signal: s.controller.signal, gateDecision: { verdict: "allow", actionDigest: digest(action), approvalId: null } });
    expect(s.publish).not.toHaveBeenCalled();
  });

  it.each([
    ["no reference", undefined],
    ["a reference for another action", { verdict: "allow" as const, actionDigest: digest({ ...action, ref: "r2" }), approvalId: null }],
    ["a malformed approval id", { verdict: "allow" as const, actionDigest: digest(action), approvalId: "browser_forged" }],
  ])("still prompts with %s", async (_name, gateDecision) => {
    const s = setup();
    const pending = s.control.authorizeAction({ binding, action, signal: s.controller.signal, ...(gateDecision ? { gateDecision } : {}) });
    await vi.waitFor(() => expect(s.publish).toHaveBeenCalledWith(expect.objectContaining({ type: "approval.requested" })));
    s.controller.abort();
    await pending.catch(() => {});
  });

  it("still refuses a closed run even with a valid reference", async () => {
    const s = setup();
    await s.registration!.close();
    await expect(s.control.authorizeAction({ binding, action, signal: new AbortController().signal,
      gateDecision: { verdict: "allow", actionDigest: digest(action), approvalId: null } })).rejects.toThrow();
    expect(s.publish).not.toHaveBeenCalled();
  });
});
