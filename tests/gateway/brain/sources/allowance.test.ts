import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainOnboardingService } from "../../../../packages/gateway/src/brain/onboarding/session-repository.js";
import { bootstrapBrainDatabase } from "../../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, OWNER } from "../brain-test-support.js";

describe("onboarding free allowance", () => {
  let store: Awaited<ReturnType<typeof createBrainDb>> | undefined;
  afterEach(async () => { await store?.destroy(); });

  async function turn(result?: "ok" | "exhausted", modelFails = false) {
    store = await createBrainDb();
    await bootstrapBrainDatabase(store.db);
    const reserve = vi.fn(async () => result!);
    const release = vi.fn(async () => undefined);
    const complete = vi.fn(async () => {
      expect(reserve).toHaveBeenCalledOnce();
      if (modelFails) throw new Error("model unavailable");
      return '{"noted":[{"kind":"pet","label":"Miso"}]}';
    });
    const answer = { describe: async () => ({ available: true, label: "Matrix AI", routeId: "matrix", allowsGoogleData: false } as const), complete };
    const service = new BrainOnboardingService(store.db, answer, undefined, result && { reserve, release });
    const start = await service.start(OWNER);
    const state = await service.answerTurn(OWNER, start.id, start.revision, "My sister is Alice.");
    return { state, complete, reserve, release, start };
  }

  it.each([undefined, "exhausted"] as const)("uses local rules when allowance is %s", async (result) => {
    const { state, complete, release } = await turn(result);
    expect(complete).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(state.notedBy.kind).toBe("local_rules");
    expect(state.noted).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Alice" })]));
  });

  it("reserves against the owner and session revision before running the model", async () => {
    const { state, reserve, release, start } = await turn("ok");
    expect(reserve).toHaveBeenCalledWith(OWNER, `${start.id}:${start.revision}`);
    expect(state.notedBy.kind).toBe("model");
    expect(release).not.toHaveBeenCalled();
  });

  it("releases a reservation when the model fails and continues locally", async () => {
    const { state, release, start } = await turn("ok", true);
    expect(release).toHaveBeenCalledWith(OWNER, `${start.id}:${start.revision}`);
    expect(state.notedBy.kind).toBe("local_rules");
  });
});
