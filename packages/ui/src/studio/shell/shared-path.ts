import { StudioTabRefSchema, type StudioSharedTabRef } from "@matrix-os/contracts/studio";

/**
 * Spec 2789 §19 (ENG-767): the window / os-view path a shared tab is saved under, so a reload (Web window layout) or a
 * restart (Electron native tab path adapter) restores the exact ref: `__shared__:kind=…&scope=…&runtime=…&owner=…&gen=…`
 * plus `&inc=…` for a terminal's incarnation. Every value is a uuid, decimal or the contract's SafeId
 * (`[A-Za-z0-9._:-]`), none of which holds `&` or `=`, so the text is reversible without escaping; parsing re-validates
 * with StudioTabRefSchema and refuses anything else (unknown or repeated keys, non-decimal generations, extra text).
 * The surface still re-authorizes on every restore: the path is a locator, never a grant.
 */
export const STUDIO_SHARED_WINDOW_PATH = "__shared__";
const PREFIX = `${STUDIO_SHARED_WINDOW_PATH}:`;
const MAX_PATH = 1024;
const KEYS = ["kind", "scope", "runtime", "owner", "gen", "inc"] as const;
type Key = (typeof KEYS)[number];
const DECIMAL = /^(?:0|[1-9][0-9]{0,15})$/;

/** The saved path for a shared ref, or null when it is not a valid shared ref. */
export function studioSharedPath(ref: StudioSharedTabRef): string | null {
  const parsed = StudioTabRefSchema.safeParse(ref);
  if (!parsed.success || parsed.data.kind !== "shared") return null;
  const value = parsed.data;
  const parts = [`kind=${value.resourceKind}`, `scope=${value.scopeId}`, `runtime=${value.runtimeId}`, `owner=${value.ownerId}`, `gen=${value.authorityGeneration}`];
  if (value.terminalIncarnation !== undefined) parts.push(`inc=${value.terminalIncarnation}`);
  const path = PREFIX + parts.join("&");
  return path.length <= MAX_PATH ? path : null;
}

/** The exact shared ref a saved path names, or null for any other, tampered or partial path. */
export function parseStudioSharedPath(path: string): StudioSharedTabRef | null {
  if (typeof path !== "string" || path.length > MAX_PATH || !path.startsWith(PREFIX)) return null;
  const fields = new Map<Key, string>();
  for (const part of path.slice(PREFIX.length).split("&")) {
    const separator = part.indexOf("=");
    const key = part.slice(0, separator) as Key;
    if (separator <= 0 || !KEYS.includes(key) || fields.has(key)) return null;
    fields.set(key, part.slice(separator + 1));
  }
  const gen = fields.get("gen");
  if (gen === undefined || !DECIMAL.test(gen)) return null;
  const inc = fields.get("inc");
  const parsed = StudioTabRefSchema.safeParse({
    kind: "shared", resourceKind: fields.get("kind"), scopeId: fields.get("scope"), runtimeId: fields.get("runtime"), ownerId: fields.get("owner"),
    authorityGeneration: Number(gen), ...(inc === undefined ? {} : { terminalIncarnation: inc }),
  });
  return parsed.success && parsed.data.kind === "shared" ? parsed.data : null;
}
