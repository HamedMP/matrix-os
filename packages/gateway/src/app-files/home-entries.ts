import { stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { BigIntStats } from "node:fs";
import { errnoCode } from "./errors.js";

type Identity = Pick<BigIntStats, "dev" | "ino">;
export const fileIdentity = ({ dev, ino }: Identity): string => `${dev}:${ino}`;
const under = (path: string, name: string) => path === name || path.startsWith(`${name}/`);

async function statOrNull(path: string): Promise<BigIntStats | null> {
  try { return await stat(path, { bigint: true }); }
  catch (error: unknown) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** The identities of the named home entries that exist, and the names of those that do not. */
export async function homeEntryIdentities<T extends string>(homePath: string, names: readonly T[]): Promise<{ found: Map<string, T>; missing: T[] }> {
  const found = new Map<string, T>();
  const missing: T[] = [];
  for (const name of names) {
    const entry = await statOrNull(join(homePath, name));
    if (entry) found.set(fileIdentity(entry), name); else missing.push(name);
  }
  return { found, missing };
}

/**
 * The first of the named home entries that a resolved location is, or is
 * inside of. Existing entries are compared by identity, so a disk that ignores
 * case, a link or a second name for a directory gives the same answer. Parents
 * a write would create do not exist yet, and their nearest existing parent
 * decides. A name that is missing is matched in any case, because creating
 * "Apps" on a disk that ignores case creates "apps". Names are lower case.
 */
export async function homeEntryContaining<T extends string>(homePath: string, target: string, names: readonly T[]): Promise<T | null> {
  const home = resolve(homePath);
  const path = relative(home, target).split(sep).join("/");
  const named = names.find(name => under(path, name));
  if (named) return named;
  const { found, missing } = await homeEntryIdentities(home, names);
  for (let current = target; current !== home && current.startsWith(`${home}${sep}`); current = dirname(current)) {
    const entry = await statOrNull(current);
    const name = entry && found.get(fileIdentity(entry));
    if (name) return name;
  }
  const folded = path.normalize("NFKC").toLowerCase();
  return missing.find(name => under(folded, name)) ?? null;
}
