// Detects (Herdr import phase 3a): adopting the wrong terminals (another space, an excluded
// one, one Matrix already owns), a half-labelled batch after a core failure, and un-adopt
// that removes more than Matrix's labels or touches the program.
import { describe, expect, it, vi } from "vitest";
import type { HerdrImportTerminal } from "@matrix-os/contracts/terminal-agent-status";
import {
  HERDR_ADOPTION_LABELS,
  labelHerdrAdoption,
  planHerdrAdoption,
  unlabelHerdrTerminals,
} from "../../packages/terminal-runtime/src/herdr-adoption.js";

const SPACE = "spe474ff3ac540877c875fedcb7c2b6d4a";
const OTHER = "spaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const terminal = (address: string, overrides: Partial<HerdrImportTerminal> = {}): HerdrImportTerminal => ({
  address, name: null, title: `title ${address}`,
  space: { id: SPACE, name: "matrix-os" }, tab: { id: "tbad4120267f5e028657acd9119406b8f4", name: "retire fast-ci" },
  cwd: "projects/matrix-os", createdAtMs: 1, adopted: false, facts: { observedAtMs: 1 }, ...overrides,
});
let counter = 0;
const nextName = () => `matrix-tab-${(++counter).toString(16).padStart(32, "0")}`;

describe("planHerdrAdoption", () => {
  it("adopts a whole Herdr space minus the checklist, skipping adopted terminals and other spaces", () => {
    const plan = planHerdrAdoption({
      session: "default", spaceId: SPACE, exclude: ["t3"], newInternalName: nextName,
      terminals: [
        terminal("t1"), terminal("t2"), terminal("t3"),
        terminal("t4", { adopted: true }),
        terminal("t5", { space: { id: OTHER, name: "atv" } }),
        terminal("t6", { space: null }),
      ],
    });
    expect(plan.adopt.map((entry) => entry.address)).toEqual(["t1", "t2"]);
    expect(plan.adopt[0]).toMatchObject({ internalName: expect.stringMatching(/^matrix-tab-[0-9a-f]{32}$/), title: "title t1", cwd: "projects/matrix-os" });
    expect(plan.skipped).toEqual([
      { address: "t3", reason: "excluded" },
      { address: "t4", reason: "adopted" },
    ]);
    expect(plan.space).toEqual({ id: SPACE, name: "matrix-os" });
  });

  it("returns nothing to adopt for a space it does not see", () => {
    expect(planHerdrAdoption({ session: "default", spaceId: OTHER, exclude: [], newInternalName: nextName, terminals: [terminal("t1")] }))
      .toEqual({ space: null, adopt: [], skipped: [] });
  });
});

describe("labelHerdrAdoption", () => {
  const plan = () => planHerdrAdoption({ session: "default", spaceId: SPACE, exclude: [], newInternalName: nextName, terminals: [terminal("t1"), terminal("t2"), terminal("t3")] });

  it("labels each terminal in its own session as a Matrix tab of the import workspace", async () => {
    const call = vi.fn(async () => ({}));
    const adopted = await labelHerdrAdoption({ call, session: "default", workspaceSessionName: `matrix-h-${"b".repeat(32)}`, plan: plan() });
    expect(adopted.map((entry) => entry.address)).toEqual(["t1", "t2", "t3"]);
    expect(call.mock.calls[0]).toEqual(["terminal.label", {
      terminal: "t1",
      labels: {
        "matrix.owner": "matrix", "matrix.workspace": `matrix-h-${"b".repeat(32)}`,
        "matrix.tab": adopted[0]!.internalName, "matrix.imported-from": "default",
      },
    }]);
  });

  it("removes the labels it already set when one terminal cannot be labelled", async () => {
    const call = vi.fn(async (_method: string, params: { terminal: string; labels: Record<string, string> }) => {
      if (params.terminal === "t3" && params.labels["matrix.owner"]) throw new Error("terminal gone");
      return {};
    });
    await expect(labelHerdrAdoption({ call, session: "default", workspaceSessionName: `matrix-h-${"b".repeat(32)}`, plan: plan() }))
      .rejects.toThrow("herdr_adoption_failed");
    const removals = call.mock.calls.filter(([, params]) => Object.values(params.labels).every((value) => value === ""));
    expect(removals.map(([, params]) => params.terminal).sort()).toEqual(["t1", "t2"]);
    expect(removals[0]![1].labels).toEqual(Object.fromEntries(HERDR_ADOPTION_LABELS.map((key) => [key, ""])));
  });
});

describe("unlabelHerdrTerminals", () => {
  it("removes exactly Matrix's adoption labels, never ends the program, and reports what it could not reach", async () => {
    const call = vi.fn(async (method: string, params: { terminal: string }) => {
      if (params.terminal === "t9") throw new Error("gone");
      return { method };
    });
    const result = await unlabelHerdrTerminals({ call, addresses: ["t1", "t9"] });
    expect(result).toEqual({ released: ["t1"], failed: ["t9"] });
    expect(call.mock.calls.every(([method]) => method === "terminal.label")).toBe(true);
    expect(call.mock.calls[0]![1]).toEqual({ terminal: "t1", labels: Object.fromEntries(HERDR_ADOPTION_LABELS.map((key) => [key, ""])) });
  });
});
