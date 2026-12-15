import { z } from "zod/v4";

/** Minimum group size before a role or team label is shown (R12 k-anonymity). */
export const ATTRIBUTION_K = 3;

export const AttributionSchema = z.strictObject({
  kind: z.enum(["role_team", "team", "anonymous", "named"]),
  label: z.string().min(1).max(160),
});
export type Attribution = z.infer<typeof AttributionSchema>;

export interface AttributionSubject {
  roleLabel: string;
  teamLabel: string;
  /** Display name, used only when the person consented to show it. */
  displayName: string | null;
  showName: boolean;
}

export interface AttributionPopulation {
  /** Shared participants holding this role in this team. */
  sameRoleInTeam: number;
  /** Shared participants in this team. */
  inTeam: number;
}

/**
 * The label a finding or quote carries. Names appear only with consent; with
 * fewer than k people a role falls back to the team, and a small team to
 * "a participant".
 */
export function attributionFor(subject: AttributionSubject, population: AttributionPopulation): Attribution {
  const role = subject.roleLabel.trim();
  const team = subject.teamLabel.trim();
  if (subject.showName && subject.displayName && subject.displayName.trim()) {
    const name = subject.displayName.trim();
    return { kind: "named", label: team ? `${name}, ${team}` : name };
  }
  if (role && team && population.sameRoleInTeam >= ATTRIBUTION_K) return { kind: "role_team", label: `${role}, ${team}` };
  if (team && population.inTeam >= ATTRIBUTION_K) return { kind: "team", label: `someone in ${team}` };
  return { kind: "anonymous", label: "a participant" };
}
