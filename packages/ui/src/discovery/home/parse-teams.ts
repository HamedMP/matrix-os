/** Team names typed as a comma list. */
export function parseTeams(value: string): string[] {
  return value.split(",").map((team) => team.trim()).filter(Boolean);
}
