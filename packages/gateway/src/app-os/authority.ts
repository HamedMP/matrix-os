import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";

/** The owner's approvals. */
export const APP_OS_GRANTS_FILE = "system/app-os-grants.json";
/** Which installations have ended, so that their IDs stay invalid. */
export const APP_OS_INSTALLATIONS_FILE = "system/app-os-installations.json";
/** Only this gateway writes these, and only for this computer's app directories. */
export const APPROVALS_AUTHORITY_FILES: readonly string[] = [APP_OS_GRANTS_FILE, APP_OS_INSTALLATIONS_FILE];

/** An authority file is unreadable or malformed. It is never replaced automatically. */
export class GrantsUnavailableError extends Error {
  constructor() { super("App grants are unavailable"); this.name = "GrantsUnavailableError"; }
}

/** The parsed authority file, or null while there is none. */
export async function readAuthorityFile<T>(path: string, maxBytes: number, parse: (value: unknown) => T | undefined): Promise<T | null> {
  let value: unknown;
  try {
    await lstat(path);
    value = (await readBoundedJsonFileWithIdentity(path, maxBytes))?.value;
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    console.warn("[app-os] grants unreadable", error instanceof Error ? error.name : "UnknownError");
    throw new GrantsUnavailableError();
  }
  const parsed = parse(value);
  if (parsed !== undefined) return parsed;
  console.warn("[app-os] grants file is malformed");
  throw new GrantsUnavailableError();
}

/** Whether a home-relative path spells an authority file, whatever its case and separators. */
export function namesApprovalsAuthority(relativePath: string): boolean {
  const path = relativePath.split(/[\\/]+/).filter(segment => segment !== "" && segment !== ".").join("/");
  return APPROVALS_AUTHORITY_FILES.includes(path.normalize("NFKC").toLowerCase());
}

/** Null when nothing is there. */
async function orMissing<T>(read: Promise<T>): Promise<T | null> {
  try { return await read; }
  catch (error: unknown) {
    if (error instanceof Error && ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/** Whether an absolute path reaches an authority file, also through a link or another name for its directory. */
export async function isApprovalsAuthority(homePath: string, path: string): Promise<boolean> {
  if (namesApprovalsAuthority(relative(homePath, path))) return true;
  const parent = await orMissing(realpath(dirname(path)));
  if (parent === null) return false;
  if (namesApprovalsAuthority(relative(await realpath(homePath), join(parent, basename(path))).split(sep).join("/"))) return true;
  const target = await orMissing(stat(path, { bigint: true }));
  if (!target?.isFile()) return false;
  for (const file of APPROVALS_AUTHORITY_FILES) {
    const authority = await orMissing(stat(join(homePath, file), { bigint: true }));
    if (authority && authority.dev === target.dev && authority.ino === target.ino) return true;
  }
  return false;
}
