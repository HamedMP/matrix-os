import { describe, expect, it } from "vitest";

import { billingPlanName, moreGroupsFor, profileDetail, profileInitials, SETTINGS_HOME_ROWS } from "../../packages/contracts/src/mobile.js";

describe("M12.1 More groups", () => {
  it("leaves out rows a surface cannot open, and groups that end up empty", () => {
    const groups = moreGroupsFor(new Set(["files", "settings"]));
    expect(groups.map((group) => [group.title, group.links.map((link) => link.label)])).toEqual([
      ["Apps", ["Files"]],
      ["You", ["Settings"]],
    ]);
  });

  it("groups More and retains access to existing conversations alongside the Figma M12.1 rows", () => {
    const all = moreGroupsFor(new Set(["agents", "schedules", "shared", "browser", "store", "files", "apps", "chats", "settings"]));
    expect(all.map((group) => [group.title, group.links.map((link) => link.label)])).toEqual([
      ["", ["Agents", "Schedules", "Team", "Browser runs"]],
      ["Apps", ["Matrix Store", "Files", "My apps", "Chats"]],
      ["You", ["Settings"]],
    ]);
    // Team opens what is shared with you on a phone (ENG-767 §19).
    expect(all[0]!.links[2]).toEqual({ id: "shared", label: "Team", detail: "Folders, chats and terminals shared with you" });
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

  it("names the plan the same way on both phones (the Billing row value)", () => {
    expect(billingPlanName("matrix_free")).toBe("Free");
    expect(billingPlanName("matrix_builder")).toBe("Builder");
    expect(billingPlanName("matrix_future")).toBe("matrix_future");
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
