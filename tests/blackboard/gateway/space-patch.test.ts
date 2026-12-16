// Spec 2797 → The change ladder (rung 1), Themes, Design rules → Contrast
// (T078). Faults caught: `space_patch` not reaching the stored theme or
// composer style; an unreadable theme saved because the model asked for it;
// an override the owner never asked for, or one carrying another turn's id;
// a kept contrast override that does not warn the owner; and the owner's own
// `PATCH /space` saving an unreadable theme without their override.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerSettings, Theme } from "@matrix-os/contracts/blackboard";
import { createBlackboardRoutes } from "../../../packages/gateway/src/blackboard/routes.js";
import { createHarness, OWNER, PRINCIPAL, until, type Harness } from "./compose-harness.js";

/** Night with an accent almost the colour of its surfaces: fails the 3:1 mark rule. */
const FAINT: Theme = { preset: "night", overrides: { accent: "#1A1A18" } };
const COMPOSER: ComposerSettings = {
  rest: "bottom", voice: "tap", model: "auto",
  style: { shape: "square", size: "lg", anchor: "bottom-left", orb: "accent" },
};

describe("space_patch (rung 1)", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  async function turn(text: string, viewId: string) {
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text, model: "auto", context: { viewId } });
    await until(() => ["done", "failed"].includes(harness.compose.get(OWNER, turnId)?.status ?? ""));
    return harness.compose.get(OWNER, turnId)!;
  }

  it("changes the theme and the composer's style, saved with the commit and announced to the shell", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    const before = await harness.repository.getOrCreateSpace(OWNER);
    harness.setScript(async (tools) => {
      const staged = await tools.space_patch!({ patch: { theme: { preset: "paper", overrides: { accent: "#2F6FDB" } }, composer: COMPOSER }, note: "Paper" });
      expect(staged.data).toEqual({ ok: true, saved: "with the next views_commit" });
      expect((await tools.views_commit!({ summary: "Paper theme, composer on the left" })).data).toEqual({ ok: true, revision: null });
    });
    const result = await turn("Make it paper and move the composer to the left", id);
    expect(result.status).toBe("done");

    const after = await harness.repository.getOrCreateSpace(OWNER);
    expect(after.space.theme).toEqual({ preset: "paper", overrides: { accent: "#2F6FDB" } });
    expect(after.space.composer).toEqual(COMPOSER);
    expect(after.revision).toBe(before.revision + 1);
    expect(harness.frames).toContainEqual(expect.objectContaining({ type: "space.patched", revision: after.revision }));
    // A space-only turn leaves the view's history alone.
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
  });

  it("refuses a theme that fails contrast when the owner did not ask for it", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    let staged: unknown;
    harness.setScript(async (tools) => {
      staged = (await tools.space_patch!({ patch: { theme: FAINT }, note: "Moody" })).data;
      return "I kept your theme readable.";
    });
    await turn("Make it moodier", id);
    expect(staged).toEqual({ ok: false, issues: [expect.objectContaining({ rule: "contrast", message: expect.stringMatching(/needs 3:1/) })] });
    expect((await harness.repository.getOrCreateSpace(OWNER)).space.theme).toEqual({ preset: "night" });
  });

  it("refuses an override the owner did not ask for, or one from another turn", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    const replies: unknown[] = [];
    harness.setScript(async (tools, input) => {
      replies.push((await tools.space_patch!({ patch: { theme: { ...FAINT, override: [{ rule: "contrast", turnId: input.deps.turnId }] } }, note: "Moody" })).data);
      replies.push((await tools.space_patch!({ patch: { theme: { ...FAINT, override: [{ rule: "contrast", turnId: "turn_01JF9M4TZZZZZZZZZZZZZZZZ" }] } }, note: "Moody" })).data);
    });
    await turn("Make it moodier", id);
    expect(replies).toEqual([
      { ok: false, issues: [expect.objectContaining({ rule: "contrast", message: expect.stringMatching(/did not ask/) })] },
      { ok: false, issues: [expect.objectContaining({ rule: "contrast", message: expect.stringMatching(/this turn's id/) })] },
    ]);
    expect((await harness.repository.getOrCreateSpace(OWNER)).space.theme).toEqual({ preset: "night" });
  });

  it("keeps a failing theme when the owner asked for it, with a readability warning in the reply and the summary", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    let staged: unknown;
    harness.setScript(async (tools, input) => {
      const theme = { ...FAINT, override: [{ rule: "contrast" as const, turnId: input.deps.turnId }] };
      staged = (await tools.space_patch!({ patch: { theme }, note: "Faint accent" })).data;
      await tools.views_commit!({ summary: "Made the accent barely visible" });
    });
    const result = await turn("Make the accent barely visible", id);
    expect(staged).toEqual({ ok: true, saved: "with the next views_commit", warning: "Some text in this theme may be hard to read." });
    expect(result.summary).toMatch(/Set aside: contrast/);
    expect(result.summary).toMatch(/may be hard to read/);
    const { space } = await harness.repository.getOrCreateSpace(OWNER);
    expect(space.theme.override).toEqual([{ rule: "contrast", turnId: result.turnId }]);
  });
});

describe("PATCH /space (the owner's own theme edit)", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  it("saves a failing theme only with the owner's override, and then warns", async () => {
    harness = await createHarness();
    const app = createBlackboardRoutes({ service: harness.service, gate: { isEnabled: async () => true }, getUserId: () => OWNER });
    const send = (patch: unknown, mutationId: string, baseRevision: number) => app.request("/space", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRevision, mutationId, patch }),
    });
    const { revision } = await harness.repository.getOrCreateSpace(OWNER);

    const refused = await send({ theme: FAINT }, "m_faint", revision);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "The view breaks a rule", issues: [expect.objectContaining({ rule: "contrast" })] });
    expect((await harness.repository.getOrCreateSpace(OWNER)).revision).toBe(revision);

    const kept = await send({ theme: { ...FAINT, override: [{ rule: "contrast" }] } }, "m_faint_ok", revision);
    expect(kept.status).toBe(200);
    expect(await kept.json()).toMatchObject({ revision: revision + 1, warning: "Some text in this theme may be hard to read." });

    const readable = await send({ theme: { preset: "grove" } }, "m_grove", revision + 1);
    expect(await readable.json()).not.toHaveProperty("warning");
    vi.restoreAllMocks();
  });
});
