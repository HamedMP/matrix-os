/**
 * The development GitHub token for local test mode (spec 2730 "Local test
 * mode"): `MATRIX_FACTORY_DEV_GITHUB_TOKEN`, or the owner file
 * `~/system/factory/dev-github-token` that Control Tower's setup notice saves.
 *
 * The file is owner-only (0600, written atomically through a temp file and a
 * rename); a symlinked, group- or world-readable, oversized or malformed file
 * is ignored. The token is never logged and never returned by any route.
 */
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FactoryDevGithubTokenSchema, FactoryError } from "@matrix-os/contracts/factory";

/** Relative to the owner's home (`MATRIX_HOME`). */
export const DEV_GITHUB_TOKEN_FILE = "system/factory/dev-github-token";
const MAX_FILE_BYTES = 1024;

export interface DevGithubTokenStore {
  /** The token in use: the saved owner file, else the environment value. */
  current(): string | null;
  present(): boolean;
  /** Read the owner file once at startup. */
  load(): Promise<void>;
  /** Validate and save a pasted token (owner-only file); it is used from the next mint. */
  save(token: string): Promise<void>;
}

export function createDevGithubTokenStore(options: {
  homePath: string;
  envToken: string | null;
  log?: (message: string) => void;
}): DevGithubTokenStore {
  const log = options.log ?? ((message: string) => console.warn(`[factory] ${message}`));
  const file = join(options.homePath, DEV_GITHUB_TOKEN_FILE);
  let saved: string | null = null;

  async function readSaved(): Promise<string | null> {
    let info;
    try {
      info = await lstat(file);
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === "ENOENT") return null;
      log(`development GitHub token file could not be read (${(error as { code?: unknown }).code ?? "unknown"})`);
      return null;
    }
    if (!info.isFile()) {
      log("development GitHub token file is not a regular file; ignored");
      return null;
    }
    if ((info.mode & 0o077) !== 0) {
      log("development GitHub token file is readable by others; ignored (chmod 600 it or save the token again)");
      return null;
    }
    if (info.size > MAX_FILE_BYTES) {
      log("development GitHub token file is too large; ignored");
      return null;
    }
    const parsed = FactoryDevGithubTokenSchema.safeParse(await readFile(file, "utf8"));
    if (!parsed.success) {
      log("development GitHub token file does not hold a GitHub token; ignored");
      return null;
    }
    return parsed.data;
  }

  return {
    current: () => saved ?? options.envToken,
    present: () => Boolean(saved ?? options.envToken),
    async load() {
      saved = await readSaved();
    },
    async save(token) {
      const parsed = FactoryDevGithubTokenSchema.safeParse(token);
      if (!parsed.success) throw new FactoryError("invalid_request", 400);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        const handle = await open(temp, "wx", 0o600);
        try {
          await handle.writeFile(`${parsed.data}\n`, "utf8");
        } finally {
          await handle.close();
        }
        await chmod(temp, 0o600);
        await rename(temp, file);
      } catch (error: unknown) {
        await rm(temp, { force: true });
        throw error;
      }
      saved = parsed.data;
    },
  };
}
