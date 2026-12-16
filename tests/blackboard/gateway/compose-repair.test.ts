// Spec 2797 → Kernel generation pipeline → Steps 6 (Repair), Failure modes
// ("Validator rejects ops after 2 repair rounds"). Faults caught: a turn that
// throws away every good change because one block still breaks a taste rule
// after two repairs; a partial commit that keeps the broken block, or loses
// the owner's view when nothing valid is left; and a summary that hides what
// was left out.
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, OWNER, PRINCIPAL, until, type Harness } from "./compose-harness.js";

const RENAME = { op: "replace", path: "/root/children/0/props/label", value: "Spent this month" };
const TWO_HEROES = [
  { op: "add", path: "/root/children/0/emphasis", value: "hero" },
  { op: "add", path: "/root/children/1/emphasis", value: "hero" },
];
const FILLER_STAT = {
  op: "add", path: "/root/children/-",
  value: { id: "n_hello", type: "stat", layout: { span: 12 }, props: { label: "Welcome to your money" }, bind: { value: "spend | count" } },
};

describe("after two failed repair rounds", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  async function run(text: string, ops: unknown[]) {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    const commits: Array<{ isError: boolean; data: any }> = [];
    harness.setScript(async (tools) => {
      expect((await tools.views_patch!({ viewId: id, ops, note: "Draft" })).data.ok).toBe(true);
      // The model never repairs: three commits of the same draft.
      for (let round = 0; round < 3; round += 1) {
        commits.push(await tools.views_commit!({ viewId: id, summary: "Tidied the money view" }));
        if (round < 2) expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
      }
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text, model: "auto", context: { viewId: id } });
    await until(() => ["done", "failed"].includes(harness.compose.get(OWNER, turnId)?.status ?? ""));
    return { id, turnId, commits };
  }

  it("returns the rules to fix for the first two commits", async () => {
    const { commits } = await run("Tidy this", [RENAME, ...TWO_HEROES]);
    expect(commits[0]!.data).toEqual({ ok: false, issues: [expect.objectContaining({ rule: "one-hero", nodeId: "n_cats" })] });
    expect(commits[1]!.data).toEqual(commits[0]!.data);
  });

  it("commits the valid part, restoring a changed block that still breaks a rule, and says what was left out", async () => {
    const { id, turnId, commits } = await run("Tidy this", [RENAME, ...TWO_HEROES]);
    expect(commits[2]!.data).toEqual({ ok: true, revision: 2, leftOut: ["changes to chart.donut"] });
    const { view } = await harness.repository.getView(OWNER, id);
    expect(view.root.children![0]).toMatchObject({ id: "n_total", emphasis: "hero", props: { label: "Spent this month" } });
    expect(view.root.children![1]!.emphasis).toBeUndefined();
    expect(harness.compose.get(OWNER, turnId)).toMatchObject({ status: "done", revision: 2, summary: "Tidied the money view. Left out: changes to chart.donut" });
    expect(harness.frames.find((frame) => frame.type === "compose.done")).toMatchObject({ summary: "Tidied the money view. Left out: changes to chart.donut" });
  });

  it("drops a new block that still breaks a rule and keeps the rest", async () => {
    const { id, commits } = await run("Tidy this", [RENAME, FILLER_STAT]);
    expect(commits[2]!.data).toEqual({ ok: true, revision: 2, leftOut: ["the new stat"] });
    const { view } = await harness.repository.getView(OWNER, id);
    expect(view.root.children!.map((child) => child.id)).toEqual(["n_total", "n_cats", "n_rows"]);
    expect(view.root.children![0]!.props!.label).toBe("Spent this month");
  });

  it("fails the turn and keeps the view when nothing valid is left", async () => {
    const { id, turnId, commits } = await run("Tidy this", [FILLER_STAT]);
    expect(commits[2]!.data).toEqual({ ok: false, stop: true });
    expect(harness.compose.get(OWNER, turnId)).toMatchObject({ status: "failed", error: { code: "invalid" } });
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
  });
});
