import { describe, expect, it } from "vitest";

import { moreGroupsFor, profileDetail, profileInitials, SETTINGS_HOME_ROWS } from "../../packages/contracts/src/mobile.js";

describe("M12.1 More groups", () => {
  it("leaves out rows a surface cannot open, and groups that end up empty", () => {
    const groups = moreGroupsFor(new Set(["chats", "files", "settings"]));
    expect(groups.map((group) => [group.title, group.links.map((link) => link.label)])).toEqual([
      ["Apps", ["Chats", "Files"]],
      ["You", ["Settings"]],
    ]);
  });
});

describe("M12.2 Settings home", () => {
  it("lists the rows in the Figma order", () => {
    expect(SETTINGS_HOME_ROWS.map((card) => card.map((row) => row.label))).toEqual([
      ["Computers", "Agents and providers", "Rabbits and approvals"],
      ["Notifications", "Appearance", "Identity and personality"],
      ["Billing", "Account"],
    ]);
  });

  it("makes profile initials and detail from what is known", () => {
    expect(profileInitials("Hamed Mohammadpour")).toBe("HM");
    expect(profileInitials("hamed")).toBe("HA");
    expect(profileInitials("  ")).toBe("?");
    expect(profileDetail("hamed@finna.ai", "Free")).toBe("hamed@finna.ai · Free plan");
    expect(profileDetail(null, "Free")).toBe("Free plan");
    expect(profileDetail("a@b.c", null)).toBe("a@b.c");
  });
});
