/** FR-34: default names come from the plush family (76-G, 76-H); never reused among live rabbits. */
export const RABBIT_FAMILY_NAMES = ["Pixel", "Scout", "Coco", "Bolt", "Hazel", "Rosie", "Dash", "Snooze", "Toast", "Pip", "Clover", "Juniper", "Maple", "Quill", "Medic"] as const;

/** Agent names are at most 80 characters; a suffix shortens the base instead of overflowing. */
export const RABBIT_NAME_MAX = 80;
const withSuffix = (base: string, suffix: number) => `${base.slice(0, RABBIT_NAME_MAX - String(suffix).length - 1).trimEnd()} ${suffix}`;

export function pickRabbitName(requested: string | undefined, liveNames: ReadonlySet<string>): string {
  const taken = new Set([...liveNames].map((name) => name.toLowerCase()));
  if (requested?.trim()) {
    const base = requested.trim();
    if (!taken.has(base.toLowerCase())) return base;
    for (let suffix = 2; suffix <= taken.size + 2; suffix += 1) if (!taken.has(withSuffix(base, suffix).toLowerCase())) return withSuffix(base, suffix);
  }
  const family = RABBIT_FAMILY_NAMES.find((name) => !taken.has(name.toLowerCase()));
  if (family) return family;
  for (let suffix = 2; ; suffix += 1) if (!taken.has(`pixel ${suffix}`)) return `Pixel ${suffix}`;
}
