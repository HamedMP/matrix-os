import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { isHomeRelativeFolderPath, StudioCloneAttemptSchema } from "@matrix-os/contracts/studio";
import { z } from "zod/v4";
import { NativeProjectCloneError, type NativeCheckoutBinding } from "./port";

const exec = promisify(execFile);
const MAX_CLONE_MS = 5 * 60_000;
// Electron's main-process single-instance lock makes a prior executor unable to publish.
const executorId = randomUUID();
const Repository = "[A-Za-z0-9][A-Za-z0-9_.-]{0,98}/[A-Za-z0-9][A-Za-z0-9_.-]{0,98}";
const HttpsOrigin = new RegExp(`^https://github\\.com/(${Repository}?)(?:\\.git)?/?$`, "i");
const SshOrigin = new RegExp(`^(?:git@github\\.com:|ssh://git@github\\.com/)(${Repository}?)(?:\\.git)?/?$`, "i");
const RecipeKey = new RegExp(`^(https|ssh):(${Repository})$`);
const ACKNOWLEDGMENT = "matrix-studio-checkout.json";
const Acknowledgment = z.strictObject({
  version: z.literal(1),
  attempt: StudioCloneAttemptSchema,
  profileId: z.uuid(),
  recipeKey: z.string().regex(RecipeKey),
  path: z.string().min(1).max(4096),
  directoryIdentity: z.string().min(1).max(256),
  gitDirectoryIdentity: z.string().min(1).max(256),
});

interface Recipe {
  protocol: "https" | "ssh";
  repository: string;
}

export type LocalCloneTransfer = (options: {
  recipe: Recipe;
  destination: string;
  parent: string;
  signal: AbortSignal;
}) => Promise<void>;

function controlledGitEnvironment(): NodeJS.ProcessEnv {
  const env = {
    ...process.env,
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  } as NodeJS.ProcessEnv;
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_CONFIG_") && key !== "GIT_CONFIG_GLOBAL" && key !== "GIT_CONFIG_NOSYSTEM") delete env[key];
  }
  delete env.GIT_CONFIG;
  delete env.GIT_DIR;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_ASKPASS;
  return env;
}

export async function readLocalCloneRecipe(directory: string, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const { stdout } = await exec("git", ["config", "--local", "--get", "remote.origin.url"], {
      cwd: directory, timeout: 5000, maxBuffer: 4096, encoding: "utf8", signal, env: controlledGitEnvironment(),
    });
    const https = HttpsOrigin.exec(stdout.trim());
    if (https?.[1]) return `https:${https[1]}`;
    const ssh = SshOrigin.exec(stdout.trim());
    return ssh?.[1] ? `ssh:${ssh[1]}` : undefined;
  } catch (error: unknown) {
    signal?.throwIfAborted();
    if ((error as { code?: unknown }).code !== 1) {
      console.warn("[studio-projects] Saved clone recipe unavailable", error instanceof Error ? error.name : "UnknownError");
    }
    return undefined;
  }
}

const transfer: LocalCloneTransfer = async ({ recipe, destination, parent, signal }) => {
  const url = recipe.protocol === "ssh" ? `git@github.com:${recipe.repository}.git` : `https://github.com/${recipe.repository}.git`;
  try {
    await exec("git", [
      "-c", "http.followRedirects=false", "-c", "credential.helper=", "-c", "core.askPass=",
      "clone", "--template=", "--", url, destination,
    ], { cwd: parent, timeout: MAX_CLONE_MS, maxBuffer: 1024 * 1024, signal, env: {
      ...controlledGitEnvironment(), GIT_ALLOW_PROTOCOL: recipe.protocol,
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
      GIT_SSH_VARIANT: "ssh",
    } });
  } catch (error: unknown) {
    signal.throwIfAborted();
    const stderr = error instanceof Error && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
    if (/Permission denied \(publickey\)|could not read Username|Authentication failed/i.test(stderr)) {
      throw new NativeProjectCloneError("repository_auth_required");
    }
    console.warn("[studio-projects] Local clone failed", error instanceof Error ? error.name : "UnknownError");
    throw new NativeProjectCloneError("clone_failed");
  }
};

async function homeDirectory(home: string, path: string): Promise<string> {
  try {
    const root = await realpath(home);
    const folder = await realpath(resolve(root, path));
    if (!isHomeRelativeFolderPath(relative(root, folder).split(sep).join("/")) || !(await stat(folder)).isDirectory()) {
      throw new NativeProjectCloneError("invalid_destination");
    }
    return folder;
  } catch (error: unknown) {
    if (error instanceof NativeProjectCloneError) throw error;
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw new NativeProjectCloneError("invalid_destination");
    }
    throw error;
  }
}

async function directoryIdentity(path: string) {
  const entry = await lstat(path, { bigint: true });
  return entry.isDirectory() ? `${entry.dev}:${entry.ino}:${entry.birthtimeNs}` : null;
}

async function hasIdentity(path: string, identity: string | null) {
  if (!identity) return false;
  try {
    return await directoryIdentity(path) === identity;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function pathMissing(path: string) {
  try {
    await lstat(path);
    return false;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

export function createLocalClonePort(
  home: string, profileId: string, runTransfer: LocalCloneTransfer = transfer,
): NonNullable<NativeCheckoutBinding["clone"]> {
  return {
    executorId,
    async defaults(saved, signal) {
      signal?.throwIfAborted();
      const recipe = RecipeKey.exec(saved);
      if (!recipe?.[2]) return undefined;
      const name = recipe[2].split("/")[1]!.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 63);
      let parentFolder: string;
      try {
        parentFolder = await homeDirectory(home, "projects");
      } catch (error: unknown) {
        if (!(error instanceof NativeProjectCloneError && error.code === "invalid_destination")) throw error;
        parentFolder = await homeDirectory(home, "");
      }
      signal?.throwIfAborted();
      return { parentFolder, name, recipeLabel: recipe[2] };
    },

    async destination(input, signal) {
      const parent = await homeDirectory(home, input.parentFolder);
      signal?.throwIfAborted();
      return join(parent, input.name);
    },

    async run({ attempt, path, recipeKey }, signal) {
      const recipe = RecipeKey.exec(recipeKey);
      if (!recipe?.[2] || (recipe[1] !== "https" && recipe[1] !== "ssh")) throw new NativeProjectCloneError("unsupported_recipe");
      const parent = await homeDirectory(home, dirname(path));
      if (parent !== dirname(path)) throw new NativeProjectCloneError("wrong_target");
      const parentIdentity = await directoryIdentity(parent);
      if (!await pathMissing(path)) throw new NativeProjectCloneError("folder_conflict");
      let claim: string | null = null;
      let staging: string | undefined;
      let stagingIdentity: string | null = null;
      let published = false;
      try {
        signal.throwIfAborted();
        staging = await mkdtemp(join(parent, ".matrix-studio-clone-"));
        stagingIdentity = await directoryIdentity(staging);
        const destination = join(staging, "checkout");
        await runTransfer({ recipe: { protocol: recipe[1], repository: recipe[2] }, destination, parent: staging, signal });
        if (await readLocalCloneRecipe(destination, signal) !== recipeKey) throw new NativeProjectCloneError("wrong_target");
        const gitDirectory = join(destination, ".git");
        const [identity, gitIdentity] = await Promise.all([directoryIdentity(destination), directoryIdentity(gitDirectory)]);
        if (!identity || !gitIdentity) throw new NativeProjectCloneError("wrong_target");
        const acknowledgment = Acknowledgment.parse({
          version: 1, attempt, profileId, recipeKey, path, directoryIdentity: identity, gitDirectoryIdentity: gitIdentity,
        });
        await writeFile(join(gitDirectory, ACKNOWLEDGMENT), JSON.stringify(acknowledgment), { mode: 0o600, flag: "wx", flush: true });
        if (!await hasIdentity(parent, parentIdentity) || !await hasIdentity(staging, stagingIdentity)
          || !await hasIdentity(destination, identity) || !await hasIdentity(gitDirectory, gitIdentity)) {
          throw new NativeProjectCloneError("wrong_target");
        }
        try {
          await mkdir(path, { mode: 0o700 });
        } catch (error: unknown) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new NativeProjectCloneError("folder_conflict");
          throw error;
        }
        claim = await directoryIdentity(path);
        if (!claim || !await hasIdentity(parent, parentIdentity) || !await hasIdentity(path, claim)) {
          throw new NativeProjectCloneError("wrong_target");
        }
        signal.throwIfAborted();
        await rename(destination, path);
        published = true;
        return { ...attempt, path, authorityId: profileId, bindingId: profileId, directoryIdentity: identity, gitDirectoryIdentity: gitIdentity };
      } catch (error: unknown) {
        if (signal.aborted && !published) throw new NativeProjectCloneError("clone_failed");
        throw error;
      } finally {
        if (staging && await hasIdentity(staging, stagingIdentity)) await rm(staging, { recursive: true, force: true });
        if (await hasIdentity(path, claim)) {
          try { await rmdir(path); }
          catch (error: unknown) {
            if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          }
        }
      }
    },

    async recover({ attempt, path, recipeKey, executorId: reservedBy }, signal) {
      signal.throwIfAborted();
      let occupiedWithoutProof: { code: "folder_conflict" } | null = null;
      try {
        // A prior main process cannot finish its rename. A directory without proof stays untouched.
        if (reservedBy && reservedBy !== executorId && await homeDirectory(home, dirname(path)) === dirname(path)) {
          if (await pathMissing(path)) return { code: "clone_failed" };
          occupiedWithoutProof = { code: "folder_conflict" };
        }
        if (await homeDirectory(home, path) !== path || !await directoryIdentity(join(path, ".git"))) return occupiedWithoutProof;
        const file = await open(join(path, ".git", ACKNOWLEDGMENT), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        let contents: string;
        try {
          const info = await file.stat();
          if (!info.isFile() || info.size > 8192) return occupiedWithoutProof;
          const data = Buffer.alloc(info.size + 1);
          const { bytesRead } = await file.read(data, 0, data.length, 0);
          if (bytesRead !== info.size) return occupiedWithoutProof;
          contents = data.toString("utf8", 0, bytesRead);
        } finally {
          await file.close();
        }
        const acknowledgment = Acknowledgment.safeParse(JSON.parse(contents));
        if (!acknowledgment.success) return occupiedWithoutProof;
        const saved = acknowledgment.data;
        if (saved.profileId !== profileId || saved.path !== path || saved.recipeKey !== recipeKey
          || saved.attempt.projectId !== attempt.projectId || saved.attempt.computerId !== attempt.computerId
          || saved.attempt.clientRequestId !== attempt.clientRequestId) return occupiedWithoutProof;
        if (!await hasIdentity(path, saved.directoryIdentity) || !await hasIdentity(join(path, ".git"), saved.gitDirectoryIdentity)) {
          return occupiedWithoutProof;
        }
        signal.throwIfAborted();
        return {
          ...attempt, authorityId: profileId, bindingId: profileId, path,
          directoryIdentity: saved.directoryIdentity, gitDirectoryIdentity: saved.gitDirectoryIdentity,
        };
      } catch (error: unknown) {
        signal.throwIfAborted();
        if ((error instanceof NativeProjectCloneError && error.code === "invalid_destination")
          || error instanceof SyntaxError
          || ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return occupiedWithoutProof;
        throw error;
      }
    },
  };
}
