import { z } from "zod/v4";
import {
  MAX_STUDIO_SPACE_MEMBERS, MAX_STUDIO_SPACES, STUDIO_LEGACY_IMPORT_BATCH, STUDIO_LEGACY_SPACE_COLORS,
  StudioSpaceMapHerdrInputSchema, studioSpaceComputerKey,
  type StudioSpaceComputer, type StudioSpaceItem, type StudioSpaceMapHerdrInput,
} from "@matrix-os/contracts/studio";
import type { StudioSpacesController } from "./studio-spaces.js";
import type { SidebarSpaceItemFact } from "../model/sidebar-owner-spaces.js";
import type { SidebarSources } from "../model/sidebar-model.js";

/** Local unscoped prototype data. The originating host prompts for the destination account before invoking migration. */
export const LEGACY_STUDIO_SPACES_STORAGE_KEY = "studio-next:sidebar.spaces.v1";
const LEGACY_WORKSPACE_STORAGE_KEY = "studio-next:workspace.v1";
const MAX_SAVED_LENGTH = 256 * 1024;
const MAX_EXPORT_BYTES = 1024 * 1024;
const LegacyId = z.string().regex(/^us_[A-Za-z0-9]{1,40}$/);
const OldColor = z.enum(STUDIO_LEGACY_SPACE_COLORS);
const OldName = z.string().trim().min(1).max(60);
const OldSpace = z.strictObject({ id: LegacyId, computer: z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/), name: OldName, color: OldColor });
const Document = z.object({
  version: z.literal(1), spaces: z.array(z.unknown()).max(MAX_STUDIO_SPACES),
  members: z.unknown().optional(), colors: z.unknown().optional(), names: z.unknown().optional(),
});
const OldKey = /^[\w|:.-]{1,200}$/;
const LegacyWorkspace = z.object({ tabs: z.array(z.unknown()).max(400) });
const ExportSpaceDocument = Document.extend({ spaces: z.array(OldSpace).max(MAX_STUDIO_SPACES) })
  .refine(({ spaces }) => new Set(spaces.map(({ id }) => id)).size === spaces.length, "Duplicate Space ID");
const LegacyExport = z.strictObject({
  format: z.literal("matrix-studio-next-spaces"), version: z.literal(1), spaces: ExportSpaceDocument, workspace: LegacyWorkspace,
});
type PreviousSpaces = Pick<StudioLegacyMigrationInput, "raw" | "pinnedIds">;
const PinnedSpaceTab = z.object({
  kind: z.literal("studio-scope"),
  params: z.object({ scope: z.literal("space"), scopeId: z.string().regex(OldKey), pinned: z.literal(true) }),
});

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

export function readLegacyStudioSpaces(storage: Pick<Storage, "getItem">): PreviousSpaces | null {
  function read(key: string): unknown {
    try {
      const value = storage.getItem(key);
      return value && value.length <= MAX_SAVED_LENGTH ? JSON.parse(value) : null;
    } catch (error: unknown) {
      console.warn("[studio-spaces] previous profile data unreadable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }
  const parsed = Document.safeParse(read(LEGACY_STUDIO_SPACES_STORAGE_KEY));
  if (!parsed.success) return null;
  const workspace = LegacyWorkspace.safeParse(read(LEGACY_WORKSPACE_STORAGE_KEY));
  return previousSpaces(parsed.data, workspace.data?.tabs ?? []);
}

/** Read only the explicitly selected, bounded export. The current profile is never seeded. */
export async function readLegacyStudioSpacesExport(file: File): Promise<PreviousSpaces | null> {
  if (file.size === 0 || file.size > MAX_EXPORT_BYTES) return null;
  try {
    const parsed = LegacyExport.safeParse(JSON.parse(await file.text()));
    if (!parsed.success) return null;
    return previousSpaces(parsed.data.spaces, parsed.data.workspace.tabs);
  } catch (error: unknown) {
    console.warn("[studio-spaces] export unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

function previousSpaces(raw: z.infer<typeof Document>, tabs: readonly unknown[]): PreviousSpaces | null {
  const pinnedIds = tabs.flatMap((tab) => {
    const pinned = PinnedSpaceTab.safeParse(tab);
    return pinned.success ? [pinned.data.params.scopeId] : [];
  });
  if (!raw.spaces.length && !entries(raw.names, 1).length && !entries(raw.colors, 1).length && !pinnedIds.length) return null;
  return { raw, pinnedIds };
}

export function legacyStudioInventory(sources: SidebarSources, facts: readonly SidebarSpaceItemFact[], deviceId: string): Pick<StudioLegacyMigrationInput, "computers" | "items" | "herdr"> {
  const targets = sources.ownerSpaces?.computers ?? {};
  const computers = Object.values(targets).flatMap<{ key: string; computer: StudioSpaceComputer }>((computer) => {
    if (computer.kind === "runtime") return [{ key: computer.runtimeSlot, computer }];
    return computer.sshHost === null && computer.deviceId === deviceId ? [{ key: "this-mac", computer }] : [];
  });
  const items = facts.flatMap<{ key: string; item: StudioSpaceItem }>(({ item }) => {
    if (item.kind === "chat") return [{ key: `chat:${item.chatId}`, item }];
    // The prototype's native address keys carry no creation identity.
    if (item.computer.kind !== "runtime") return [];
    if (item.kind === "terminal") return [{ key: `${item.computer.runtimeSlot}|${item.workspaceId}:${item.tabId}`, item }];
    return item.kind === "agent" ? [{ key: `a:${item.computer.runtimeSlot}:${item.nodeId}`, item }] : [];
  });
  const hostedComputers = new Map(sources.computers.flatMap((computer) => {
    const target = targets[computer.id];
    return target?.kind === "runtime" ? [[target.runtimeSlot, computer] as const] : [];
  }));
  const herdrBindings = facts.flatMap((fact) => {
    const { item } = fact;
    if (item.kind !== "terminal" || !fact.herdr) return [];
    const source = fact.herdr.source;
    const computer = hostedComputers.get(item.computer.runtimeSlot);
    const terminal = computer?.terminals.find((entry) => entry.id === `${item.workspaceId}:${item.tabId}` && entry.incarnation === item.incarnation);
    const name = terminal?.workspaceTab?.workspaceName ?? terminal?.herdrSpace;
    const parsed = StudioSpaceMapHerdrInputSchema.safeParse({ source, name });
    return parsed.success ? [{ key: `${item.computer.runtimeSlot}:${item.workspaceId}`, binding: parsed.data }] : [];
  });
  // Several panes may provide the same verified space. Conflicting sources stay ambiguous in the migration.
  const herdr = [...new Map(herdrBindings.map((entry) => [
    JSON.stringify([entry.key, entry.binding.source]), entry,
  ])).values()];
  return { computers, items, herdr };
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
