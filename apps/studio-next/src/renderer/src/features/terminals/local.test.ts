import { describe, expect, it } from "vitest";
import { applyLocal, factsFromLocal, withThisMac, type LocalFact } from "./local";
import { statusOf } from "./model";
import { rowTarget } from "./row-actions";

const fact = (id: string, extra: Partial<LocalFact> = {}): LocalFact => ({ id, title: id, status: null, statusAt: null, turn: 1, seenTurn: 1, finished: false, ...extra });

// This Mac's herdr-core facts must show the same Herdr states as computer terminals.
describe("This Mac terminal facts", () => {
  it("maps herdr-core states to the sidebar's working / needs you / done / idle", () => {
    const facts = factsFromLocal("this-mac", [
      fact("t1", { status: "working", agent: "claude" }),
      fact("t2", { status: "blocked" }),
      fact("t3", { status: "done", turn: 3, seenTurn: 2 }),
      fact("t4", { status: "done", turn: 3, seenTurn: 3 }),
      fact("vps/t5"),
    ]);
    const status = (id: string) => statusOf(facts[`this-mac|local:${id}`]);
    expect([status("t1"), status("t2"), status("t3"), status("t4"), status("vps/t5")]).toEqual(["working", "needs-you", "done", "idle", "idle"]);
    expect(facts["this-mac|local:t1"]?.agent).toBe("claude");
  });

  it("replaces only This Mac's terminals and keeps other computers' facts", () => {
    const other = factsFromLocal("laptop", [fact("t9")]);
    const before = { ...other, ...factsFromLocal("this-mac", [fact("t1"), fact("t2")]) };
    const after = applyLocal(before, "this-mac", [fact("t2", { title: "renamed" })]);
    expect(Object.keys(after).sort()).toEqual(["laptop|local:t9", "this-mac|local:t2"]);
    expect(after["this-mac|local:t2"]?.name).toBe("renamed");
  });

  it("lets the sidebar menu act on This Mac rows by address", () => {
    expect(rowTarget("this-mac|local:vps/t7")).toEqual({ computer: "this-mac", workspaceId: "local", tabId: "vps/t7" });
  });
});

// Fault caught: a green "online" This Mac while Electron main says its terminal runtime is missing.
describe("This Mac in the computer list", () => {
  it("is online while its runtime answers and offline when the runtime is missing", () => {
    expect(withThisMac([], true, "live")[0]).toMatchObject({ slot: "this-mac", health: "online" });
    expect(withThisMac([], true, undefined)[0]).toMatchObject({ health: "online" });
    expect(withThisMac([], true, "error")[0]).toMatchObject({ health: "offline", meta: "not set up" });
    expect(withThisMac([], false, "error")).toEqual([]);
  });
});
