import { constants } from "node:fs";
import { open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { MAX_IMPORT_FILE_BYTES, nameFromFile, parseGhosttyTheme, ThemeImportError, type ImportedTheme } from "@matrix-os/terminal-themes";

const MAX_FILES = 200;

function isUnavailable(error: unknown): boolean {
  return error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(String(error.code));
}

async function readTheme(directory: string, name: string): Promise<ImportedTheme | null> {
  try {
    const handle = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      const { size } = stat;
      if (!stat.isFile() || size === 0 || size > MAX_IMPORT_FILE_BYTES) return null;
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
        if (bytesRead === 0) return null;
        offset += bytesRead;
      }
      if ((await handle.stat()).size !== size) return null;
      return parseGhosttyTheme(buffer.toString("utf8"), nameFromFile(name));
    } finally {
      await handle.close();
    }
  } catch (error: unknown) {
    if (error instanceof ThemeImportError || isUnavailable(error)) return null;
    throw error;
  }
}

/** Reads only custom Ghostty palettes inside the owner's configuration directory. */
export async function detectGhosttyThemes(homePath: string, xdgConfigHome?: string): Promise<ImportedTheme[]> {
  if (process.platform === "win32") return [];
  try {
    const home = await realpath(homePath);
    const configHome = xdgConfigHome && isAbsolute(xdgConfigHome) ? xdgConfigHome : join(home, ".config");
    const directory = await realpath(join(configHome, "ghostty", "themes"));
    const location = relative(home, directory);
    if (!location || isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`)) return [];
    const themes: ImportedTheme[] = [];
    let inspected = 0;
    for await (const entry of await opendir(directory)) {
      if (++inspected > MAX_FILES) break;
      if (!entry.isFile()) continue;
      const theme = await readTheme(directory, entry.name);
      if (theme) themes.push(theme);
    }
    return themes.sort((a, b) => a.name.localeCompare(b.name));
  } catch (error: unknown) {
    if (isUnavailable(error)) return [];
    throw error;
  }
}
