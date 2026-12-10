import { z } from "zod/v4";
import {
  CollaborationActorIdSchema, CollaborationIdSchema, CollaborationRuntimeIdSchema, CollaborationTerminalIncarnationSchema,
} from "@matrix-os/contracts";
import { StudioTabRefSchema, type StudioTabRef } from "@matrix-os/contracts/studio";
import { studioHost } from "../registry/studio-host.js";

/**
 * Spec 2789 §19 (ENG-767): one builtin tab, `__shared__`, for an item someone shared with the actor (a chat, terminal,
 * project, folder or file on the owner's computer). The tab carries only the item's directory locator: the ids that
 * name it and the authority generation the actor last saw. Never an organization id, role, label or content; the
 * surface re-authorizes against the owner runtime on every mount (StudioSharedSurface).
 */
export const STUDIO_SHARED_PATH = "__shared__";
export const STUDIO_SHARED_KINDS = ["chat", "terminal", "project", "folder", "file"] as const;
export type StudioSharedKind = (typeof STUDIO_SHARED_KINDS)[number];

export const StudioSharedLocatorSchema = z.strictObject({
  scopeId: CollaborationIdSchema,
  runtimeId: CollaborationRuntimeIdSchema,
  ownerId: CollaborationActorIdSchema,
  kind: z.enum(STUDIO_SHARED_KINDS),
  authorityGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** ENG-570: the terminal incarnation the actor last attached to; WS-1's adapter decides whether it still binds. */
  terminalIncarnation: CollaborationTerminalIncarnationSchema.optional(),
}).refine((locator) => locator.kind === "terminal" || locator.terminalIncarnation === undefined, "Only a terminal has an incarnation");
export type StudioSharedLocator = z.infer<typeof StudioSharedLocatorSchema>;

// Tab params accept lowercase slugs (≤ 80) and UUIDs only. Runtime, owner and incarnation ids carry uppercase, '_', '.'
// and ':', so they travel reversibly encoded: an 'i' prefix, then [a-z0-9-] as is, '_' + letter for an uppercase
// letter, '__' for '_', '_0' for '.', '_1' for ':'. An id that would not fit is refused, never truncated or hashed.
const MAX_PARAM = 80;
const ENCODED = /^i[a-z0-9_-]*$/;

function encodeId(id: string): string | null {
  let out = "i";
  for (const char of id) {
    if (/[a-z0-9-]/.test(char)) out += char;
    else if (/[A-Z]/.test(char)) out += `_${char.toLowerCase()}`;
    else if (char === "_") out += "__";
    else if (char === ".") out += "_0";
    else if (char === ":") out += "_1";
    else return null;
  }
  return out.length <= MAX_PARAM ? out : null;
}

function decodeId(value: string | undefined): string | null {
  if (value === undefined || !ENCODED.test(value)) return null;
  let out = "";
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index]!;
    if (char !== "_") { out += char; continue; }
    const next = value[index + 1];
    index += 1;
    if (next === undefined) return null;
    if (/[a-z]/.test(next)) out += next.toUpperCase();
    else if (next === "_") out += "_";
    else if (next === "0") out += ".";
    else if (next === "1") out += ":";
    else return null;
  }
  return out;
}

const PARAM_KEYS = new Set(["scope", "runtime", "owner", "kind", "gen", "inc"]);

/** The tab ref for a locator, or null when the locator is invalid or its ids do not fit the tab contract. */
export function studioSharedRef(locator: StudioSharedLocator): StudioTabRef | null {
  const parsed = StudioSharedLocatorSchema.safeParse(locator);
  if (!parsed.success) return null;
  const value = parsed.data;
  const runtime = encodeId(value.runtimeId);
  const owner = encodeId(value.ownerId);
  const inc = value.terminalIncarnation === undefined ? undefined : encodeId(value.terminalIncarnation);
  if (!runtime || !owner || inc === null) return null;
  const ref = StudioTabRefSchema.safeParse({
    kind: "builtin", computerId: "local", path: STUDIO_SHARED_PATH,
    params: { scope: value.scopeId, runtime, owner, kind: value.kind, gen: String(value.authorityGeneration), ...(inc ? { inc } : {}) },
  });
  return ref.success ? ref.data : null;
}

/** The exact locator a `__shared__` ref carries, or null for any other, tampered or partial ref. */
export function studioSharedLocator(ref: StudioTabRef | null | undefined): StudioSharedLocator | null {
  if (ref?.kind !== "builtin" || ref.path !== STUDIO_SHARED_PATH || !ref.params) return null;
  const params = ref.params;
  if (Object.keys(params).some((key) => !PARAM_KEYS.has(key))) return null;
  const gen = params.gen;
  if (!gen || !/^[1-9][0-9]{0,15}$/.test(gen)) return null;
  const runtimeId = decodeId(params.runtime);
  const ownerId = decodeId(params.owner);
  const terminalIncarnation = params.inc === undefined ? undefined : decodeId(params.inc);
  if (runtimeId === null || ownerId === null || terminalIncarnation === null) return null;
  const parsed = StudioSharedLocatorSchema.safeParse({
    scopeId: params.scope, runtimeId, ownerId, kind: params.kind, authorityGeneration: Number(gen),
    ...(terminalIncarnation === undefined ? {} : { terminalIncarnation }),
  });
  return parsed.success ? parsed.data : null;
}

/** One key per locator: two tabs (or two mounts) for the same item agree, a different item never collides. */
export function studioSharedLocatorKey(locator: StudioSharedLocator): string {
  return [locator.scopeId, locator.runtimeId, locator.ownerId, locator.kind, locator.authorityGeneration, locator.terminalIncarnation ?? ""].join("|");
}

/**
 * Opens (or focuses) the shared item's tab through the bound Studio host. Returns false, opening nothing, when the
 * locator is invalid or its ids cannot travel in a tab ref. WS-11's Team rows call it with a directory locator.
 */
export function openStudioShared(locator: StudioSharedLocator, options: { title?: string } = {}): boolean {
  const ref = studioSharedRef(locator);
  if (!ref) {
    console.warn("[studio] openStudioShared refused an invalid locator");
    return false;
  }
  studioHost.host.openTab(ref, { title: options.title ?? "Shared item" });
  return true;
}

/** Whether a tab ref is a shared item's tab. */
export function isStudioSharedRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && ref.path === STUDIO_SHARED_PATH;
}
