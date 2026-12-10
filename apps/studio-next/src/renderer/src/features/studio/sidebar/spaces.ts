import { z } from "zod/v4";
import { create } from "zustand";
import { readPersisted, writePersisted } from "@/platform/persist";

/**
 * Spaces the person makes (Figma 95.5/95.6) and their overrides. A space belongs to one computer.
 *
 * LOCAL ONLY (this device): the gateway has no `terminal.spaces.*` or `terminal.tabs.moveToSpace`
 * yet (studio-next-gaps.md, "sidebar option A"). Derived spaces (one per terminal workspace: the
 * computer's `main`, each project's workspace, adopted Herdr spaces) come from the computer; only
 * the person's own spaces, which row sits in which of them, and colour/name overrides live here.
 * Moving a row never moves anything on disk and never ends a session.
 */

export const SPACE_COLORS = ["yellow", "blue", "red", "green", "cyan", "magenta"] as const;
export type SpaceColor = (typeof SPACE_COLORS)[number];

export const MAX_LOCAL_SPACES = 100;
const MAX_MEMBERS = 4000;
const MAX_OVERRIDES = 400;
const NAME_MAX = 60;

const LocalSpaceSchema = z.object({
  id: z.string().regex(/^us_[A-Za-z0-9]{1,40}$/),
  computer: z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/),
  name: z.string().min(1).max(NAME_MAX),
  color: z.enum(SPACE_COLORS),
}).strict();
export type LocalSpace = z.infer<typeof LocalSpaceSchema>;

export interface SpacesDoc {
  version: 1;
  spaces: LocalSpace[];
  /** Row key → local space id. */
  members: Record<string, string>;
  /** Space id (derived or local) → colour override. */
  colors: Record<string, SpaceColor>;
  /** Derived space id → name override. */
  names: Record<string, string>;
}

export const EMPTY_SPACES: SpacesDoc = { version: 1, spaces: [], members: {}, colors: {}, names: {} };

const KEY = /^[\w|:.-]{1,200}$/;

function cleanName(name: string): string | null {
  // eslint-disable-next-line no-control-regex
  const value = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_MAX);
  return value.length ? value : null;
}

const capped = <T,>(record: Record<string, T>, max: number): Record<string, T> => Object.fromEntries(Object.entries(record).slice(-max));

export function parseSpacesDoc(value: unknown): SpacesDoc {
  if (!value || typeof value !== "object" || Array.isArray(value)) return EMPTY_SPACES;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) return EMPTY_SPACES;
  const spaces = (Array.isArray(raw.spaces) ? raw.spaces : []).flatMap((entry) => {
    const parsed = LocalSpaceSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }).slice(0, MAX_LOCAL_SPACES);
  const ids = new Set(spaces.map((space) => space.id));
  const record = (input: unknown, ok: (key: string, value: unknown) => boolean): Record<string, never> => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return {};
    return Object.fromEntries(Object.entries(input).filter(([key, entry]) => KEY.test(key) && ok(key, entry))) as Record<string, never>;
  };
  return {
    version: 1,
    spaces,
    members: capped(record(raw.members, (_key, entry) => typeof entry === "string" && ids.has(entry)), MAX_MEMBERS),
    colors: capped(record(raw.colors, (_key, entry) => (SPACE_COLORS as readonly unknown[]).includes(entry)), MAX_OVERRIDES),
    names: capped(record(raw.names, (_key, entry) => typeof entry === "string" && cleanName(entry) === entry), MAX_OVERRIDES),
  };
}

const randomId = (): string => Math.random().toString(36).slice(2, 12).replace(/[^a-z0-9]/g, "") || "space";

export function createSpace(doc: SpacesDoc, input: { computer: string; name: string; color: SpaceColor }, nextId: () => string = randomId): { doc: SpacesDoc; id: string | null } {
  const name = cleanName(input.name);
  if (!name || doc.spaces.length >= MAX_LOCAL_SPACES) return { doc, id: null };
  const id = `us_${nextId().replace(/[^A-Za-z0-9]/g, "").slice(0, 40) || "space"}`;
  const space = LocalSpaceSchema.safeParse({ id, computer: input.computer, name, color: input.color });
  if (!space.success || doc.spaces.some((existing) => existing.id === id)) return { doc, id: null };
  return { doc: { ...doc, spaces: [...doc.spaces, space.data] }, id };
}

/** A local space renames itself; a derived one keeps a local name override. */
export function renameSpace(doc: SpacesDoc, spaceId: string, name: string): SpacesDoc {
  const value = cleanName(name);
  if (!value || !KEY.test(spaceId)) return doc;
  if (doc.spaces.some((space) => space.id === spaceId)) {
    return { ...doc, spaces: doc.spaces.map((space) => (space.id === spaceId ? { ...space, name: value } : space)) };
  }
  return { ...doc, names: capped({ ...doc.names, [spaceId]: value }, MAX_OVERRIDES) };
}

export function recolorSpace(doc: SpacesDoc, spaceId: string, color: SpaceColor): SpacesDoc {
  if (!KEY.test(spaceId)) return doc;
  return { ...doc, colors: capped({ ...doc.colors, [spaceId]: color }, MAX_OVERRIDES) };
}

/** Deletes a local space: its rows go back to their derived spaces. */
export function deleteSpace(doc: SpacesDoc, spaceId: string): SpacesDoc {
  const members = Object.fromEntries(Object.entries(doc.members).filter(([, value]) => value !== spaceId));
  const { [spaceId]: _color, ...colors } = doc.colors;
  return { ...doc, spaces: doc.spaces.filter((space) => space.id !== spaceId), members, colors };
}

/** Puts a row in a local space (null: back to its derived space). */
export function moveToSpace(doc: SpacesDoc, rowKey: string, spaceId: string | null): SpacesDoc {
  if (!KEY.test(rowKey)) return doc;
  const { [rowKey]: _previous, ...rest } = doc.members;
  if (spaceId === null) return { ...doc, members: rest };
  if (!doc.spaces.some((space) => space.id === spaceId)) return doc;
  return { ...doc, members: capped({ ...rest, [rowKey]: spaceId }, MAX_MEMBERS) };
}

/** A stable colour per space id (FNV-1a), until the person picks one. */
export function spaceColorFor(id: string): SpaceColor {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return SPACE_COLORS[hash % SPACE_COLORS.length]!;
}

const STORAGE_KEY = "sidebar.spaces.v1";

interface SpacesState {
  doc: SpacesDoc;
  apply(change: (doc: SpacesDoc) => SpacesDoc): void;
  create(input: { computer: string; name: string; color: SpaceColor }): string | null;
}

export const useLocalSpaces = create<SpacesState>((set, get) => ({
  doc: parseSpacesDoc(readPersisted(STORAGE_KEY)),
  apply(change) {
    const doc = change(get().doc);
    if (doc === get().doc) return;
    set({ doc });
    writePersisted(STORAGE_KEY, doc);
  },
  create(input) {
    const { doc, id } = createSpace(get().doc, input);
    if (id) get().apply(() => doc);
    return id;
  },
}));
