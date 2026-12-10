/**
 * Default computer names (Hamed decision 2026-12-10 16:2x). A new computer is named after its device when that name
 * means something; a generic one (ubuntu-4gb, localhost, raw hostnames, cloud image names) or a duplicate gets a
 * friendly name from the owner's theme, picked from the machine id so it never changes on reload. Add and Rename offer
 * suggestion chips: a Places row and a row from the theme, skipping names already taken. Names are unique per owner
 * (compared without case). Pure: every host derives the same names.
 */

export type ComputerNameTheme = "plants" | "places" | "sky";

export const COMPUTER_NAME_THEMES: Readonly<Record<ComputerNameTheme, { label: string; words: readonly string[] }>> = {
  plants: {
    label: "Plants & flowers",
    words: [
      "Fern", "Maple", "Willow", "Juniper", "Lavender", "Sage", "Clover", "Ivy", "Lotus", "Orchid",
      "Tulip", "Daisy", "Poppy", "Iris", "Lily", "Rose", "Jasmine", "Magnolia", "Cedar", "Birch",
      "Aspen", "Cypress", "Bamboo", "Cactus", "Aloe", "Basil", "Mint", "Thyme", "Rosemary", "Dahlia",
      "Peony", "Violet", "Marigold", "Sunflower", "Heather", "Hazel", "Rowan", "Laurel", "Olive", "Acacia",
    ],
  },
  places: {
    label: "Places & landscapes",
    words: [
      "Meadow", "Canyon", "Harbor", "Summit", "Valley", "Prairie", "Lagoon", "Fjord", "Glacier", "Dune",
      "Delta", "Ridge", "Grove", "Marsh", "Bay", "Cove", "Mesa", "Tundra", "Savanna", "Reef",
      "Cliff", "Crater", "Forest", "Island", "Oasis", "Plateau", "Rapids", "Shore", "Brook", "Cape",
      "Field", "Glen", "Hollow", "Lake", "Peak", "Bluff", "Butte", "Inlet", "Moor", "Steppe",
    ],
  },
  sky: {
    label: "Sky & space",
    words: [
      "Aurora", "Comet", "Nebula", "Nova", "Orbit", "Pulsar", "Quasar", "Zenith", "Eclipse", "Galaxy",
      "Meteor", "Cosmos", "Halo", "Vega", "Sirius", "Orion", "Lyra", "Polaris", "Rigel", "Altair",
      "Andromeda", "Titan", "Luna", "Mercury", "Venus", "Jupiter", "Saturn", "Neptune", "Pluto", "Io",
      "Europa", "Callisto", "Atlas", "Dawn", "Dusk", "Twilight", "Stardust", "Equinox", "Solstice", "Corona",
    ],
  },
};

/** The Places row of suggestion chips, before the theme row. */
export const COMPUTER_PLACE_SUGGESTIONS = ["Home", "Work", "Studio", "Office", "Bedroom", "Cloud"] as const;

const GENERIC_WORD = /^(localhost|raspberrypi|ubuntu|debian|fedora|centos|alpine|arch|archlinux|rocky|almalinux|kali|pop-os|server|host|computer|desktop|laptop|vps|node|machine|instance|default|none|unknown)$/i;
const GENERIC_PREFIX = /^(ubuntu|debian|fedora|centos|alpine|rocky|almalinux|vps|ip|instance|droplet|ec2|vm|node|server|host)[-_.\d]/i;
const WINDOWS_DEFAULT = /^(desktop|laptop)-[a-z0-9]{6,}$/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const HEXISH = /^(?=.*\d)[0-9a-f-]{8,}$/i;
const IMAGE_TOKENS = /(amd64|arm64|aarch64|x86_64|\d+gb|\d+vcpu|noble|jammy|focal|bookworm|bullseye)/i;
const IMAGE_FILE = /\.(zst|img|qcow2|iso|raw|vmdk)$/i;

/** A device name as a person would read it: trimmed, without a `.local` / `.lan` / `.home` suffix. */
function cleaned(deviceName: string): string {
  return deviceName.trim().replace(/\.(local|lan|home)$/i, "");
}

/** Whether a device's own name says which machine it is (a person named it), rather than an OS or cloud default. */
export function isMeaningfulDeviceName(deviceName: string): boolean {
  const name = cleaned(deviceName);
  if (name.length < 2) return false;
  return ![GENERIC_WORD, GENERIC_PREFIX, WINDOWS_DEFAULT, IPV4, HEXISH, IMAGE_TOKENS, IMAGE_FILE].some((pattern) => pattern.test(name));
}

/** FNV-1a, so a machine's theme word is the same on every device and reload. */
function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const takenSet = (taken: readonly string[]) => new Set(taken.map((name) => name.trim().toLowerCase()));

/**
 * The name a new computer starts with: its device name when meaningful and not taken, else the first free word of the
 * owner's theme from the position its machine id hashes to; numbered ("Fern 2") only when every word is taken.
 */
export function defaultComputerName(input: { deviceName: string; machineId: string; theme: ComputerNameTheme; taken: readonly string[] }): string {
  const taken = takenSet(input.taken);
  const device = cleaned(input.deviceName);
  if (isMeaningfulDeviceName(device) && !taken.has(device.toLowerCase())) return device;
  const words = COMPUTER_NAME_THEMES[input.theme].words;
  const start = hash(input.machineId) % words.length;
  for (let offset = 0; offset < words.length; offset++) {
    const word = words[(start + offset) % words.length]!;
    if (!taken.has(word.toLowerCase())) return word;
  }
  for (let n = 2; ; n++) {
    const numbered = `${words[start]!} ${n}`;
    if (!taken.has(numbered.toLowerCase())) return numbered;
  }
}

/** Suggestion chips for Add and Rename: the free Places names, then `count` free theme words from the seed's position. */
export function computerNameSuggestions(input: { theme: ComputerNameTheme; taken: readonly string[]; seed: string; count?: number }): { places: string[]; theme: string[] } {
  const taken = takenSet(input.taken);
  const words = COMPUTER_NAME_THEMES[input.theme].words;
  const start = hash(input.seed) % words.length;
  const theme: string[] = [];
  for (let offset = 0; offset < words.length && theme.length < (input.count ?? 6); offset++) {
    const word = words[(start + offset) % words.length]!;
    if (!taken.has(word.toLowerCase())) theme.push(word);
  }
  return { places: COMPUTER_PLACE_SUGGESTIONS.filter((name) => !taken.has(name.toLowerCase())), theme };
}

/**
 * A computer's display name, the same everywhere (Studio, Settings, the CLI): the owner's name for it (the computer
 * identity store), else its device name when meaningful, else the themed default for its machine id.
 */
export function computerDisplayName(input: {
  name: string | null | undefined;
  deviceName: string;
  machineId: string;
  theme: ComputerNameTheme;
  taken: readonly string[];
}): string {
  const owned = input.name?.trim();
  return owned ? owned : defaultComputerName(input);
}

/**
 * Every computer of one owner, named at once (the one rule for Studio, Settings and the CLI): owner names first, then
 * meaningful device names, then theme words (each pass in id order, all names distinct, compared without case). A
 * computer joining renames no other computer unless it wants the very name that computer shows.
 */
export function resolveComputerDisplayNames(
  computers: readonly { id: string; name?: string | null; deviceName: string; machineId: string }[],
  theme: ComputerNameTheme,
): Map<string, string> {
  const ordered = [...computers].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const result = new Map<string, string>();
  const taken = new Set<string>();
  const claim = (id: string, name: string) => { result.set(id, name); taken.add(name.trim().toLowerCase()); };
  for (const c of ordered) {
    const own = c.name?.trim();
    if (own) claim(c.id, own);
  }
  for (const c of ordered) {
    const device = cleaned(c.deviceName);
    if (!result.has(c.id) && isMeaningfulDeviceName(device) && !taken.has(device.toLowerCase())) claim(c.id, device);
  }
  for (const c of ordered) {
    if (!result.has(c.id)) claim(c.id, defaultComputerName({ deviceName: c.deviceName, machineId: c.machineId, theme, taken: [...taken] }));
  }
  return result;
}
