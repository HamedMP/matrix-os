import { z } from "zod/v4";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";

/** The longest folder path a link may carry (the CLI sends an absolute path). */
export const OPEN_FOLDER_MAX_PATH = 4096;

const AbsoluteFolderPath = z.string().min(1).max(OPEN_FOLDER_MAX_PATH).refine(isSafeAbsoluteFolder, "Invalid folder path");

/**
 * `matrixos://open?computer=local&path=<absolute folder>` (ENG-758 `matrix open`): a folder to show in Files, or an
 * invalid link the renderer reports. Only This computer (`local`) for now; nothing opens on another computer.
 */
export const OpenFolderDeepLinkSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open"), computerId: z.literal("local"), path: AbsoluteFolderPath }),
  z.strictObject({ kind: z.literal("invalid"), reason: z.enum(["computer", "path"]) }),
]);
export type OpenFolderDeepLink = z.infer<typeof OpenFolderDeepLinkSchema>;

export const OPEN_FOLDER_DEEP_LINK_EVENTS = {
  "deeplink:open-folder": OpenFolderDeepLinkSchema,
} as const;

export const OPEN_FOLDER_DEEP_LINK_INVOKE = {
  /** The renderer pulls a link that arrived before it could listen (cold start). */
  "deeplink:take-open-folder": {
    request: z.strictObject({}),
    response: z.strictObject({ link: OpenFolderDeepLinkSchema.nullable() }),
  },
  "studio:pick-local-project-folder": {
    request: z.strictObject({}),
    response: z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("selected"), path: z.string().refine(isHomeRelativeFolderPath) }),
      z.strictObject({ status: z.literal("cancelled") }),
      z.strictObject({ status: z.literal("unavailable") }),
    ]),
  },
  "deeplink:resolve-open-folder": {
    request: z.strictObject({ path: AbsoluteFolderPath }),
    response: z.strictObject({ path: z.string().refine(isHomeRelativeFolderPath).nullable() }),
  },
} as const;

/** Absolute (POSIX or Windows drive), no control characters, no `..` segment. Files re-checks access itself. */
function isSafeAbsoluteFolder(path: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  if (!path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(path)) return false;
  return !path.split(/[\\/]/).includes("..");
}

/**
 * The folder link in `url`, `{ kind: "invalid" }` for an `open` link that fails the checks, or null for any other
 * link (shared-app, app, auth, another scheme). The path is checked here, where it enters the app (t22n).
 */
export function parseOpenFolderDeepLink(url: string, schemes: readonly string[]): OpenFolderDeepLink | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error: unknown) {
    // `new URL` throws a TypeError for anything that isn't a URL: not a folder link. Anything else is a real fault.
    if (error instanceof TypeError) return null;
    throw error;
  }
  if (!schemes.includes(parsed.protocol.replace(/:$/, "")) || parsed.hostname !== "open") return null;
  if (parsed.searchParams.get("computer") !== "local") return { kind: "invalid", reason: "computer" };
  const path = parsed.searchParams.get("path") ?? "";
  return AbsoluteFolderPath.safeParse(path).success ? { kind: "open", computerId: "local", path } : { kind: "invalid", reason: "path" };
}
