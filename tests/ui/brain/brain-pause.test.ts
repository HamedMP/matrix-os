import { describe, expect, it, vi } from "vitest";
import { BrainPauseStore } from "../../../packages/ui/src/brain/brain-pause";
import { BrainRequestError, type BrainClient } from "../../../packages/ui/src/brain/brain-client";

const PAUSED_AT = "2026-12-08T02:00:00.000Z";

function client(overrides: Partial<BrainClient["settings"]> = {}): Pick<BrainClient, "settings"> {
  return {
    settings: {
      get: vi.fn(async () => ({ paused: false, pausedAt: null, revision: 1 })),
      pause: vi.fn(async (base: number) => ({ paused: true, pausedAt: PAUSED_AT, revision: base + 1 })),
      resume: vi.fn(async (base: number) => ({ paused: false, pausedAt: null, revision: base + 1 })),
      ...overrides,
    },
  };
}

describe("BrainPauseStore", () => {
  it("pauses optimistically, then takes the server copy", async () => {
    const c = client();
    const store = new BrainPauseStore(c);
    await store.load();
    const pending = store.toggle();
    expect(store.getState()).toMatchObject({ settings: { paused: true }, pending: true });
    await pending;
    expect(c.settings.pause).toHaveBeenCalledWith(1);
    expect(store.getState()).toMatchObject({ settings: { paused: true, pausedAt: PAUSED_AT, revision: 2 }, pending: false, error: null });
  });

  it("reconciles a 409 by reading the current settings instead of reverting blindly", async () => {
    const c = client({
      pause: vi.fn(async () => { throw new BrainRequestError(409, "conflict"); }),
    });
    const store = new BrainPauseStore(c);
    await store.load();
    (c.settings.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ paused: true, pausedAt: PAUSED_AT, revision: 5 });
    await store.toggle();
    expect(store.getState()).toMatchObject({ settings: { paused: true, revision: 5 }, pending: false, error: null });
  });

  it("reverts and shows allowlisted copy on other failures", async () => {
    const c = client({ pause: vi.fn(async () => { throw new BrainRequestError(503, "unavailable"); }) });
    const store = new BrainPauseStore(c);
    await store.load();
    await store.toggle();
    expect(store.getState()).toMatchObject({ settings: { paused: false, revision: 1 }, error: "Brain isn't available right now." });
  });

  it("follows a pause made on another surface through the event stream, ignoring stale revisions", async () => {
    const store = new BrainPauseStore(client());
    await store.load();
    store.applyEvent({ paused: true, revision: 3 }, PAUSED_AT);
    expect(store.getState().settings).toEqual({ paused: true, pausedAt: PAUSED_AT, revision: 3 });
    store.applyEvent({ paused: false, revision: 2 }, PAUSED_AT);
    expect(store.getState().settings?.paused).toBe(true);
  });
});
