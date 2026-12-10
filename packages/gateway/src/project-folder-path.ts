import { realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { DENIED_FILE_API_PREFIXES, isProtectedHomeSubpath, resolveWithinHome } from "./path-security.js";

export function folderRelative(home: string, directory: string): string {
  return relative(home, directory).split(sep).join("/");
}

export function eligibleFolderPath(home: string, directory: string): boolean {
  if (!resolveWithinHome(home, directory) || isProtectedHomeSubpath(home, directory)) return false;
  const path = folderRelative(home, directory).toLowerCase();
  return !DENIED_FILE_API_PREFIXES.some(prefix =>
    prefix === path || prefix.startsWith(`${path}/`) || path.startsWith(`${prefix}/`)
  );
}

export async function canonicalProjectFolder(homePath: string, path: string, allowHome = false) {
  const lexical = resolveWithinHome(homePath, path);
  if (!lexical || (lexical === resolve(homePath) ? !allowHome : !eligibleFolderPath(homePath, lexical))) return null;
  try {
    const [home, directory] = await Promise.all([realpath(homePath), realpath(lexical)]);
    if ((directory === home ? !allowHome : !eligibleFolderPath(home, directory)) || !(await stat(directory)).isDirectory()) {
      return null;
    }
    return { home, directory, path: folderRelative(home, directory) };
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}
