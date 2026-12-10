// Outcome (Figma 5.1 `3060:17209`, Context row `3060:17586`): the master chat's Sees row names the connectors it can
// see, one Studio Pill each ("Linear · ENG", "GitHub"), a "+N" pill past the first three, nothing while loading or
// when none are connected, partial names when one inventory failed, and fixed generic copy when nothing loaded.
// Faults detected: counts instead of names, an unbounded chip run, connectors bound to another computer or project
// on a scoped master, a chip while loading, raw error text, duplicate React keys for two accounts with one name.
import { describe, expect, it } from "vitest";
import { masterChatConnectorChips, type MasterChatConnectors } from "../../packages/ui/src/chat/master-chat-sees";

const connector = (id: string, name: string, scope = "global") => ({ id, name, scope });
const ready = (...connectors: ReturnType<typeof connector>[]): MasterChatConnectors => ({ status: "ready", connectors });

describe("masterChatConnectorChips", () => {
  it("names each connector in its own chip, in source order", () => {
    expect(masterChatConnectorChips(ready(connector("integration:l", "Linear · ENG"), connector("mcp:g", "GitHub")), "global"))
      .toEqual([{ key: "integration:l", label: "Linear · ENG" }, { key: "mcp:g", label: "GitHub" }]);
  });

  it("shows three names, then one +N chip that names the rest", () => {
    const chips = masterChatConnectorChips(ready(
      connector("a", "Gmail"), connector("b", "Slack"), connector("c", "GitHub"), connector("d", "Linear"), connector("e", "Notion"),
    ), "global");
    expect(chips.map((chip) => chip.label)).toEqual(["Gmail", "Slack", "GitHub", "+2"]);
    expect(chips[3]).toMatchObject({ key: "connectors-more", title: "Linear, Notion" });
  });

  it("keeps two accounts with the same display name as separate chips with distinct keys", () => {
    const chips = masterChatConnectorChips(ready(connector("integration:1", "Gmail"), connector("integration:2", "Gmail")), "global");
    expect(chips.map((chip) => chip.label)).toEqual(["Gmail", "Gmail"]);
    expect(new Set(chips.map((chip) => chip.key)).size).toBe(2);
  });

  it("the global master sees every connector; a scoped master sees global ones and its own scope only", () => {
    const state = ready(
      connector("g", "GitHub"), connector("c1", "Box", "computer:primary"), connector("c2", "Drop", "computer:laptop"),
      connector("p1", "Figma", "project:site"),
    );
    expect(masterChatConnectorChips(state, "global").map((chip) => chip.label)).toEqual(["GitHub", "Box", "Drop", "+1"]);
    expect(masterChatConnectorChips(state, "computer:primary").map((chip) => chip.label)).toEqual(["GitHub", "Box"]);
    expect(masterChatConnectorChips(state, "project:site").map((chip) => chip.label)).toEqual(["GitHub", "Figma"]);
  });

  it("shows nothing before sign-in, while loading, without a source, or with no connections", () => {
    expect(masterChatConnectorChips(undefined, "global")).toEqual([]);
    expect(masterChatConnectorChips({ status: "idle", connectors: [] }, "global")).toEqual([]);
    expect(masterChatConnectorChips({ status: "loading", connectors: [] }, "global")).toEqual([]);
    expect(masterChatConnectorChips(ready(), "global")).toEqual([]);
  });

  it("an inventory failure keeps the names that loaded, and only fixed copy when none did", () => {
    expect(masterChatConnectorChips({ status: "error", connectors: [connector("i", "Linear")] }, "global"))
      .toEqual([{ key: "i", label: "Linear" }]);
    expect(masterChatConnectorChips({ status: "error", connectors: [] }, "global"))
      .toEqual([{ key: "connectors-unavailable", label: "Connectors unavailable" }]);
  });
});
