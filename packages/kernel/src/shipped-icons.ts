import {
  closeSync, constants, copyFileSync, fstatSync, lstatSync, mkdirSync,
  openSync, readFileSync, readSync, renameSync, unlinkSync, type Stats,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

// OS icons are template-managed only while unchanged: a home copy is replaced
// when its bytes match a version Matrix shipped (home/.shipped-icons.json,
// written by scripts/generate-shipped-icons-manifest.mjs). Keep this rule in
// step with distro/customer-vps/host-bin/matrix-sync-bundled-home-assets.
export const SHIPPED_ICONS_MANIFEST = ".shipped-icons.json";
export const ICONS_PREFIX = "system/icons/";
const SAFE_ICON_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(png|svg)$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_MANIFEST_ICONS = 4096;
const MAX_HASHES_PER_ICON = 256;
const MAX_ICON_BYTES = 4 * 1024 * 1024;

export type ShippedIcons = ReadonlyMap<string, ReadonlySet<string>>;
export type IconSyncOutcome = "added" | "updated" | "current" | { skipped: string };

function lstatOrMissing(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Any problem yields an empty map: no home icon counts as shipped (fail closed). */
export function readShippedIcons(templateDir: string, log: (message: string) => void): ShippedIcons {
  const path = join(templateDir, SHIPPED_ICONS_MANIFEST);
  const empty = new Map<string, Set<string>>();
  try {
    const stat = lstatOrMissing(path);
    if (!stat) return empty;
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) throw new Error("not a bounded regular file");
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    const icons = (parsed as { icons?: unknown } | null)?.icons;
    if ((parsed as { version?: unknown } | null)?.version !== 1
      || typeof icons !== "object" || icons === null || Array.isArray(icons)) {
      throw new Error("unexpected shape");
    }
    const entries = Object.entries(icons);
    if (entries.length > MAX_MANIFEST_ICONS) throw new Error("too many icons");
    const shipped = new Map<string, Set<string>>();
    for (const [name, hashes] of entries) {
      if (!SAFE_ICON_NAME.test(name) || !Array.isArray(hashes) || hashes.length > MAX_HASHES_PER_ICON
        || !hashes.every((hash) => typeof hash === "string" && SHA256_HEX.test(hash))) {
        throw new Error("invalid icon entry");
      }
      shipped.set(name, new Set(hashes as string[]));
    }
    return shipped;
  } catch (err: unknown) {
    log(`Ignoring invalid shipped icon manifest: ${err instanceof Error ? err.message : String(err)}`);
    return empty;
  }
}

/** True when a directory between base and relPath's parent is a symlink or not a directory. */
function hasUnsafeAncestor(base: string, relPath: string): boolean {
  let path = base;
  for (const part of relPath.split("/").slice(0, -1)) {
    path = join(path, part);
    const stat = lstatOrMissing(path);
    if (!stat) return false;
    if (stat.isSymbolicLink() || !stat.isDirectory()) return true;
  }
  return false;
}

/** Bounded read of a regular file; null for symlinks, FIFOs, oversized or racing files. */
function readRegularFile(path: string): Buffer | null {
  const stat = lstatOrMissing(path);
  if (!stat?.isFile() || stat.size > MAX_ICON_BYTES) return null;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size > MAX_ICON_BYTES) return null;
    const bytes = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (count === 0) break;
      length += count;
    }
    return length === opened.size ? bytes.subarray(0, length) : null;
  } finally {
    closeSync(fd);
  }
}

function copyAtomic(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const tempPath = `${destination}.matrixos-${randomUUID()}.tmp`;
  try {
    copyFileSync(source, tempPath);
    renameSync(tempPath, destination);
  } catch (err: unknown) {
    try {
      unlinkSync(tempPath);
    } catch (cleanupErr: unknown) {
      if ((cleanupErr as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[boot] Failed to clean icon temp file:", cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr));
      }
    }
    throw err;
  }
}

/** A bundled PNG would outrank an owner-selected SVG of the same name in the launcher. */
function preservesOwnerSvg(homePath: string, templateDir: string, name: string): boolean {
  if (!name.endsWith(".png")) return false;
  const svgRelPath = `${ICONS_PREFIX}${name.slice(0, -4)}.svg`;
  const homeSvg = join(homePath, ...svgRelPath.split("/"));
  if (!lstatOrMissing(homeSvg)) return false;
  const selected = readRegularFile(homeSvg);
  const bundled = hasUnsafeAncestor(templateDir, svgRelPath) ? null : readRegularFile(join(templateDir, ...svgRelPath.split("/")));
  return !(selected && bundled && selected.equals(bundled));
}

export function syncTemplateIcon(
  homePath: string,
  templateDir: string,
  relPath: string,
  templateHash: string,
  shipped: ShippedIcons,
): IconSyncOutcome {
  const name = relPath.slice(ICONS_PREFIX.length);
  if (!SAFE_ICON_NAME.test(name)) return { skipped: "unsafe icon name" };
  if (hasUnsafeAncestor(homePath, relPath) || hasUnsafeAncestor(templateDir, relPath)) {
    return { skipped: "unsafe template or owner directory" };
  }
  const homeFile = join(homePath, "system", "icons", name);
  const templateFile = join(templateDir, "system", "icons", name);
  if (!lstatOrMissing(homeFile)) {
    if (preservesOwnerSvg(homePath, templateDir, name)) return { skipped: "preserving selected owner artwork" };
    copyAtomic(templateFile, homeFile);
    return "added";
  }
  const bytes = readRegularFile(homeFile);
  if (!bytes) return { skipped: "customized by user" };
  const homeHash = createHash("sha256").update(bytes).digest("hex");
  if (homeHash === templateHash) return "current";
  if (!shipped.get(name)?.has(homeHash)) return { skipped: "customized by user" };
  copyAtomic(templateFile, homeFile);
  return "updated";
}
