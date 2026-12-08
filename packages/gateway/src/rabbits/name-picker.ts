/** FR-34: default names come from the plush family (76-G, 76-H); never reused among live rabbits. */
export const RABBIT_FAMILY_NAMES = ["Pixel", "Scout", "Coco", "Bolt", "Hazel", "Rosie", "Dash", "Snooze", "Toast", "Pip", "Clover", "Juniper", "Maple", "Quill", "Medic"] as const;

export function pickRabbitName(requested: string | undefined, liveNames: ReadonlySet<string>): string {
  const taken = new Set([...liveNames].map((name) => name.toLowerCase()));
  if (requested?.trim()) {
    const base = requested.trim();
    if (!taken.has(base.toLowerCase())) return base;
    for (let suffix = 2; suffix <= taken.size + 2; suffix += 1) if (!taken.has(`${base} ${suffix}`.toLowerCase())) return `${base} ${suffix}`;
  }
  const family = RABBIT_FAMILY_NAMES.find((name) => !taken.has(name.toLowerCase()));
  if (family) return family;
  for (let suffix = 2; ; suffix += 1) if (!taken.has(`pixel ${suffix}`)) return `Pixel ${suffix}`;
}
