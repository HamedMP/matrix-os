import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { defaultFilesExclusions } from "@matrix-os/contracts";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";

export function localFolderRelativePath(root: string, directory: string): string | null {
  const nativePath = relative(root, directory);
  if (isAbsolute(nativePath)) return null;
  const path = nativePath.split(sep).join("/");
  return isHomeRelativeFolderPath(path) ? path : null;
}

export function matchesLocalFolderExclusion(path: string, exclusions: readonly string[]): boolean {
  const lower = path.toLowerCase();
  return exclusions.some((entry) => lower === entry || lower.startsWith(`${entry}/`));
}

export function localFolderExcluded(path: string, exclusions: readonly string[]): boolean {
  return path.toLowerCase().split("/").includes(".git") || matchesLocalFolderExclusion(path, exclusions);
}

export async function captureLocalFolderRoot(home: string, protectedPaths: readonly string[]) {
  const root = await realpath(home);
  const resolved = await Promise.all(protectedPaths.map(async (directory) => {
    try { return await realpath(directory); }
    catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") throw error;
      return resolve(directory);
    }
  }));
  const exclusions = [...defaultFilesExclusions(process.platform), ...resolved.flatMap((directory) => {
    const path = localFolderRelativePath(root, directory);
    return path ? [path] : [];
  })].map((path) => path.toLowerCase());
  return { root, exclusions };
}
