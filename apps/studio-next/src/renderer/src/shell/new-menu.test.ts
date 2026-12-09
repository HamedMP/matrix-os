import { describe, expect, it } from "vitest";
import type { NewTabAction } from "@/platform/feature";
import { newMenuGroups } from "./new-menu";

const Icon = () => null;
const action = (id: string, label: string, order: number): NewTabAction => ({ id, label, icon: Icon, order, run: () => undefined });

describe("New… menu (L7.1)", () => {
  it("puts New chat, New terminal and New agent session first, then make, docs, then the rest under Open", () => {
    const groups = newMenuGroups([
      action("files.new-tab", "Files", 30),
      action("terminals.new", "Terminal", 10),
      action("rabbits.new", "New rabbit", 60),
      action("chat.new-tab", "Chat", 20),
      action("agents.new-tab", "Agent…", 12),
      action("studio.add-project", "Add project…", 80),
      action("schedules.new-tab", "Schedule…", 80),
      action("computers.add", "Add a computer…", 90),
    ]);
    expect(groups.map((group) => [group.id, group.items.map((item) => item.label)])).toEqual([
      ["sessions", ["New chat", "New terminal", "New agent session"]],
      ["make", ["New project…", "New rabbit"]],
      ["docs", ["New schedule…"]],
      ["open", ["Files", "Add a computer…"]],
    ]);
    expect(groups.at(-1)?.label).toBe("Open");
  });

  it("drops empty groups", () => {
    expect(newMenuGroups([action("terminals.new", "Terminal", 10)]).map((group) => group.id)).toEqual(["sessions"]);
  });
});
