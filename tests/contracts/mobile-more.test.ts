import { describe, expect, it } from "vitest";

import { billingPlanName, moreGroupsFor, profileDetail, profileInitials, SETTINGS_HOME_ROWS } from "../../packages/contracts/src/mobile.js";

describe("M12.1 More groups", () => {
  it("leaves out rows a surface cannot open, and groups that end up empty", () => {
    const groups = moreGroupsFor(new Set(["chats", "files", "settings"]));
    expect(groups.map((group) => [group.title, group.links.map((link) => link.label)])).toEqual([
      ["Apps", ["Chats", "Files"]],
      ["You", ["Settings"]],
    ]);
  });

  it("puts Shared with me under Agents, where Figma's M12.1 has Team (ENG-767 §19)", () => {
    const groups = moreGroupsFor(new Set(["agents", "schedules", "shared"]));
    expect(groups).toEqual([{ title: "Agents", links: [
      { id: "agents", label: "Agents", detail: "Every agent and what it waits on" },
      { id: "schedules", label: "Schedules", detail: "Routines that run on their own" },
      { id: "shared", label: "Shared with me", detail: "Folders, chats and terminals people share with you" },
    ] }]);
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
