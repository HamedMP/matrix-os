import { z } from "zod/v4";
import {
  MAX_STUDIO_SPACE_MEMBERS, MAX_STUDIO_SPACES, STUDIO_LEGACY_IMPORT_BATCH, STUDIO_LEGACY_SPACE_COLORS,
  StudioSpaceMapHerdrInputSchema, studioSpaceComputerKey,
  type StudioSpaceComputer, type StudioSpaceItem, type StudioSpaceMapHerdrInput,
} from "@matrix-os/contracts/studio";
import type { StudioSpacesController } from "./studio-spaces.js";

/** Local unscoped prototype data. The originating host prompts for the destination account before invoking migration. */
export const LEGACY_STUDIO_SPACES_STORAGE_KEY = "studio-next:sidebar.spaces.v1";
const LegacyId = z.string().regex(/^us_[A-Za-z0-9]{1,40}$/);
const OldColor = z.enum(STUDIO_LEGACY_SPACE_COLORS);
const OldName = z.string().trim().min(1).max(60);
const OldSpace = z.strictObject({ id: LegacyId, computer: z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/), name: OldName, color: OldColor });
const Document = z.object({
  version: z.literal(1), spaces: z.array(z.unknown()).max(MAX_STUDIO_SPACES),
  members: z.unknown().optional(), colors: z.unknown().optional(), names: z.unknown().optional(),
});
const OldKey = /^[\w|:.-]{1,200}$/;

function entries(data: unknown, limit: number): [string, unknown][] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  return Object.entries(data).filter(([key]) => OldKey.test(key)).slice(0, limit);
}

/** A duplicate prototype key is ambiguous across computers, so drop it from the candidate index. */
function unique<T>(values: readonly { key: string; value: T }[], limit: number): ReadonlyMap<string, T> {
  const index = new Map<string, T>();
  const duplicates = new Set<string>();
  for (const { key, value } of values.slice(0, limit)) {
    if (index.has(key)) duplicates.add(key);
    index.set(key, value);
  }
  for (const key of duplicates) index.delete(key);
  return index;
}

export interface StudioLegacyMigrationInput {
  /** Captured after the owner confirms the source document belongs to their bound account. */
  authority: symbol;
  deviceId: string;
  raw: unknown;
  /** Existing prototype keys matched to independently observed, exact owner inventory. */
  computers: readonly { key: string; computer: StudioSpaceComputer }[];
  items: readonly { key: string; item: StudioSpaceItem }[];
  pinnedIds: readonly string[];
  herdr: readonly { key: string; binding: StudioSpaceMapHerdrInput }[];
}

export async function migrateLegacyStudioSpaces(controller: StudioSpacesController, input: StudioLegacyMigrationInput) {
  const requireAuthority = () => {
    if (controller.captureAuthority() !== input.authority) throw new DOMException("Studio owner changed", "AbortError");
  };
  requireAuthority();
  const doc = Document.parse(input.raw);
  const spaces = doc.spaces.flatMap((entry) => {
    const parsed = OldSpace.safeParse(entry);
    return parsed.success ? [{ key: parsed.data.id, value: parsed.data }] : [];
  });
  const localSpaces = unique(spaces, MAX_STUDIO_SPACES);
  const computers = unique(input.computers.map(({ key, computer }) => ({ key, value: computer })), 85);
  const items = unique(input.items.map(({ key, item }) => ({ key, value: item })), MAX_STUDIO_SPACE_MEMBERS);
  const herdr = unique(input.herdr.map(({ key, binding }) => ({ key, value: binding })), 400);
  const members = entries(doc.members, MAX_STUDIO_SPACE_MEMBERS);
  const names = new Map(entries(doc.names, 400));
  const colors = new Map(entries(doc.colors, 400));
  const pins = new Set(input.pinnedIds.slice(0, 400));
  const unresolved = new Set<string>();

  for (const [id, space] of localSpaces) {
    const computer = computers.get(space.computer);
    if (!computer) { unresolved.add(id); continue; }
    const itemRefs = members.flatMap(([key, target]) => {
      if (target !== id) return [];
      const item = items.get(key);
      if (item && studioSpaceComputerKey(item.computer) === studioSpaceComputerKey(computer)) return [item];
      unresolved.add(key);
      return [];
    });
    const color = OldColor.safeParse(colors.get(id));
    for (let offset = 0; offset < Math.max(1, itemRefs.length); offset += STUDIO_LEGACY_IMPORT_BATCH) {
      requireAuthority();
      await controller.importLegacy({
        source: { kind: "legacy", deviceId: input.deviceId, legacyId: id },
        name: space.name, color: color.success ? color.data : space.color,
        placement: { kind: "computer", computer }, pinned: pins.has(id), items: itemRefs.slice(offset, offset + STUDIO_LEGACY_IMPORT_BATCH),
      });
    }
  }

  for (const id of new Set([...names.keys(), ...colors.keys(), ...pins])) {
    if (localSpaces.has(id)) continue;
    const binding = herdr.get(id);
    if (!binding) { unresolved.add(id); continue; }
    const name = OldName.safeParse(names.get(id));
    const color = OldColor.safeParse(colors.get(id));
    requireAuthority();
    await controller.mapHerdr(StudioSpaceMapHerdrInputSchema.parse({
      ...binding, ...(name.success ? { name: name.data } : {}), ...(color.success ? { color: color.data } : {}), pinned: pins.has(id),
    }));
  }
  requireAuthority();
  return { unresolved: [...unresolved] };
}
