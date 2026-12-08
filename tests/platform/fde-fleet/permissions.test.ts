import { describe, expect, it } from "vitest";
import { fleetPermissionsFor } from "../../../packages/platform/src/fde-fleet/permissions.js";

describe("fleetPermissionsFor (spec 2789 R-41, §9 FDE limits)", () => {
  const roles = ["org:admin", "org:member", null] as const;
  const engagements = ["invited", "active", "readonly", "ended", null] as const;

  it("never lets an FDE read members' chats, files or brain, or decide the payer, in any state", () => {
    for (const role of roles) for (const engagement of engagements) {
      const permissions = fleetPermissionsFor({ role, engagement });
      for (const forbidden of ["member.chats.read", "member.files.read", "member.brain.read"] as const) expect(permissions.has(forbidden)).toBe(false);
      if (engagement !== null) expect(permissions.has("billing.payer.decide")).toBe(false);
    }
  });

  it("gives a customer admin the fleet and payer decisions, a member nothing, and an ended engagement nothing", () => {
    expect([...fleetPermissionsFor({ role: "org:admin", engagement: null })]).toEqual(expect.arrayContaining(["fleet.read", "fleet.provision", "billing.payer.decide"]));
    expect(fleetPermissionsFor({ role: "org:member", engagement: null }).size).toBe(0);
    expect(fleetPermissionsFor({ role: "org:member", engagement: "ended" }).size).toBe(0);
    expect(fleetPermissionsFor({ role: "org:member", engagement: "invited" }).size).toBe(0);
  });

  it("lets an active FDE provision and install, and a read-only FDE only read the fleet", () => {
    expect([...fleetPermissionsFor({ role: "org:member", engagement: "active" })].sort()).toEqual(["apps.install", "billing.payer.request", "fleet.provision", "fleet.read", "fleet.rollout"]);
    expect([...fleetPermissionsFor({ role: "org:admin", engagement: "readonly" })]).toEqual(["fleet.read"]);
  });
});
