import { MIN_AGGREGATE_GROUP, type AssignmentTarget, type TeamOverview, type TrackSummary } from "@matrix-os/contracts/academy";

/** Academy for teams derivations shared by the overview, the Assign dialog and tests (no React). */
export type EnabledOverview = Extract<TeamOverview, { status: "enabled" }>;
export type AssignChoice = { key: string; label: string; people: number; target: AssignmentTarget };

export const ACADEMY_TEAMS_URL = "https://matrix-os.com/academy/teams";

/** CSV of the aggregate rows only (hidden groups stay hidden). */
export function teamOverviewCsv(overview: EnabledOverview): string {
  const cell = (value: string | number | null) => {
    const text = value === null ? "" : String(value);
    // Neutralize spreadsheet formulas and quote every cell.
    return `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll("\"", "\"\"")}"`;
  };
  const rows = overview.rows.map((row) => [row.name, row.people, row.adoptionPct, row.activeWeekly, row.topGap?.label ?? null, row.topGap?.pct ?? null, row.track?.title ?? null]);
  return [["Team", "People", "Adoption %", "Active weekly", "Top gap", "Never tried %", "Recommended track"], ...rows].map((line) => line.map(cell).join(",")).join("\n");
}

/** Roles, then teams of 5 or more (smaller groups cannot be targeted). */
export function assignChoices(overview: EnabledOverview): AssignChoice[] {
  return [
    ...overview.roles.map((role) => ({ key: `role:${role.role}`, label: `Role: ${role.label}`, people: role.people, target: { kind: "role", role: role.role } as const })),
    ...overview.rows.filter((row) => row.people >= MIN_AGGREGATE_GROUP).map((row) => ({ key: `group:${row.groupId}`, label: `Team: ${row.name}`, people: row.people, target: { kind: "group", groupId: row.groupId } as const })),
  ];
}

/** Catalog tracks first, then the tracks recommended for roles and teams. */
export function trackOptions(tracks: TrackSummary[], overview: EnabledOverview): Array<{ id: string; label: string }> {
  const options = tracks.map((track) => ({ id: track.id, label: `${track.title} · ${track.lessonCount} lessons · ${track.estimate}` }));
  const seen = new Set(options.map((option) => option.id));
  for (const ref of [...overview.roles.map((role) => role.track), ...overview.rows.map((row) => row.track)]) {
    if (ref && !seen.has(ref.id)) {
      seen.add(ref.id);
      options.push({ id: ref.id, label: ref.title });
    }
  }
  return options;
}
