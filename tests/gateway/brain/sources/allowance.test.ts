import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainOnboardingStateSchema } from "@matrix-os/contracts/brain";
import type { BrainAnswerPort } from "../../../../packages/gateway/src/brain/ask/service.js";
import { FREE_ONBOARDING_ALLOWANCE } from "../../../../packages/gateway/src/brain/ports.js";
import { createBrainHarness, type BrainHarness } from "../brain-test-support.js";

describe("onboarding free allowance", () => {
  let harness: BrainHarness | undefined;
  afterEach(async () => { await harness?.close(); });

  async function turn(result?: "ok" | "exhausted", modelFails = false, freeOnboarding = true) {
    const reserve = vi.fn(async (): Promise<"ok" | "exhausted"> => result ?? "exhausted");
    const release = vi.fn(async () => undefined);
    const complete = vi.fn(async () => {
      if (modelFails) throw new Error("model unavailable");
      return '{"noted":[{"kind":"pet","label":"Miso"}]}';
    });
    const answer: BrainAnswerPort = {
      describe: async () => ({ available: true, label: "Matrix AI", routeId: "matrix", allowsGoogleData: false, freeOnboarding }),
      complete,
    };
    harness = await createBrainHarness({
      answer,
      ports: result ? { [FREE_ONBOARDING_ALLOWANCE]: { reserve, release } } : undefined,
      watchVault: false,
    });
    const started = await harness.request("/onboarding/start", { method: "POST" });
    expect(started.status).toBe(200);
    const start = BrainOnboardingStateSchema.parse((await started.json()).session);
    const answered = await harness.request("/onboarding/answers", {
      method: "POST",
      body: JSON.stringify({ sessionId: start.id, baseRevision: start.revision, text: "My sister is Alice." }),
    });
    expect(answered.status).toBe(200);
    const state = BrainOnboardingStateSchema.parse((await answered.json()).session);
    return { state, complete, reserve, release, start };
  }

  it.each([undefined, "exhausted", "ok"] as const)("keeps an unbound free turn local with legacy allowance %s", async (result) => {
    const { start, state, complete, reserve, release } = await turn(result);
    expect(start.notedBy.kind).toBe("local_rules");
    expect(reserve).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(state.notedBy.kind).toBe("local_rules");
    expect(state.noted).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Alice" })]));
  });

  it.each([undefined, "exhausted", "ok"] as const)("uses the selected route without consuming allowance %s", async (result) => {
    const { state, complete, reserve, release } = await turn(result, false, false);
    expect(complete).toHaveBeenCalledOnce();
    expect(reserve).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(state.notedBy.kind).toBe("model");
  });

  it("falls back locally after a chosen route fails without claiming campaign credit", async () => {
    const { state, complete, reserve, release } = await turn("ok", true, false);
    expect(complete).toHaveBeenCalledOnce();
    expect(reserve).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(state.notedBy.kind).toBe("local_rules");
  });
});
