import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ATTRIBUTION_K, attributionFor } from "../../../packages/contracts/src/discovery/attribution.js";

const subject = { roleLabel: "AP clerk", teamLabel: "Finance", displayName: "Jonas Berg", showName: false };

describe("attribution (R12)", () => {
  it("follows the k-anonymity table", () => {
    expect(attributionFor(subject, { sameRoleInTeam: 3, inTeam: 9 })).toEqual({ kind: "role_team", label: "AP clerk, Finance" });
    expect(attributionFor(subject, { sameRoleInTeam: 2, inTeam: 9 })).toEqual({ kind: "team", label: "someone in Finance" });
    expect(attributionFor(subject, { sameRoleInTeam: 2, inTeam: 2 })).toEqual({ kind: "anonymous", label: "a participant" });
    expect(attributionFor({ ...subject, showName: true }, { sameRoleInTeam: 0, inTeam: 0 })).toEqual({ kind: "named", label: "Jonas Berg, Finance" });
  });

  it("never reveals a name without consent, and never shows a group smaller than k", () => {
    fc.assert(fc.property(
      fc.record({ role: fc.string({ maxLength: 20 }), team: fc.string({ maxLength: 20 }), name: fc.option(fc.string({ minLength: 1, maxLength: 20 })), show: fc.boolean() }),
      fc.nat(10), fc.nat(10),
      (s, sameRole, extra) => {
        const population = { sameRoleInTeam: sameRole, inTeam: sameRole + extra };
        const result = attributionFor({ roleLabel: s.role, teamLabel: s.team, displayName: s.name, showName: s.show }, population);
        if (result.kind === "named") expect(s.show && s.name?.trim()).toBeTruthy();
        if (result.kind === "role_team") expect(population.sameRoleInTeam).toBeGreaterThanOrEqual(ATTRIBUTION_K);
        if (result.kind === "team") expect(population.inTeam).toBeGreaterThanOrEqual(ATTRIBUTION_K);
        if (!s.show && s.name && s.name.trim().length > 3 && !s.role.includes(s.name) && !s.team.includes(s.name)) {
          expect(result.label.includes(s.name.trim())).toBe(false);
        }
      },
    ));
  });
});
