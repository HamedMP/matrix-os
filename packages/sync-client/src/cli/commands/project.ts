import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { defineCommand } from "citty";
import { BoardSettingsResponseSchema, ProjectIdSchema } from "@matrix-os/contracts/project-tasks";
import { z } from "zod/v4";
import { requireCliAuthToken } from "../auth-state.js";
import { folderArg, FolderCommandError, reportFolderCommandError, resolveLocalFolder } from "../local-folder.js";
import { cliFetchError } from "../output.js";
import { resolveCliProfile } from "../profiles.js";

const exec = promisify(execFile);
const projectResponse = z.object({
  project: z.object({
    id: ProjectIdSchema,
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    kind: z.literal("folder"),
    localPath: z.string().min(1).max(4_096),
  }),
});

function localGateway(value: string): URL {
  const url = new URL(value);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:")
    || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash
  ) {
    throw new FolderCommandError("Use a CLI profile for this computer's local gateway.");
  }
  return url;
}

async function requestProject<T>(
  gateway: URL, token: string, route: string, schema: z.ZodType<T>, body?: Record<string, unknown>,
): Promise<T> {
  const url = new URL(gateway);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${route}`;
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  }).catch((error: unknown) => {
    throw cliFetchError(error, { timeout: "request_timeout", network: "gateway_unreachable" });
  });
  if (!response.ok) {
    if (response.status === 401) throw new FolderCommandError("Sign in to this computer's CLI profile first.", "unauthorized");
    if (response.status === 403) throw new FolderCommandError("This CLI profile cannot register or access the project.", "denied");
    if (response.status === 400) throw new FolderCommandError("The folder must be an eligible directory in this computer's Matrix home.");
    if (response.status === 409) throw new FolderCommandError("A different project already uses this name.", "conflict");
    throw new FolderCommandError("The Projects API is unavailable.", "unavailable");
  }
  const result = schema.safeParse(await response.json());
  if (!result.success) throw new FolderCommandError("The Projects API returned an invalid response.", "unavailable");
  return result.data;
}

async function needsGitInit(folder: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    await exec("git", ["-C", folder, "rev-parse", "--git-dir"], { env, timeout: 10_000 });
    return false;
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === 128 && "stderr" in error
      && typeof error.stderr === "string" && error.stderr.startsWith("fatal: not a git repository"))) {
      throw new FolderCommandError("Could not inspect Git in this folder.", "git_failed");
    }
  }
  try {
    await lstat(join(folder, ".git"));
    throw new FolderCommandError("The existing .git entry could not be opened.", "git_failed");
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return true;
    throw error;
  }
}

async function initProject(args: { path?: string; profile?: string; gateway?: string; dev?: boolean }): Promise<string> {
  const folder = await resolveLocalFolder(args.path);
  const name = basename(folder).trim();
  if (name.length === 0 || name.length > 128) throw new FolderCommandError("Choose a folder with a project name of 1–128 characters.");
  const profile = await resolveCliProfile(args);
  const gateway = localGateway(profile.gatewayUrl);
  const token = await requireCliAuthToken(profile);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
  env.LC_ALL = "C";
  const initializeGit = await needsGitInit(folder, env);
  const folderId = createHash("sha256").update(folder).digest("hex");
  // The gateway's fallback for names without ASCII letters or digits is random.
  // Keep the same slug as well as the same request ID when preparing the board is retried.
  const slug = /[a-z0-9]/i.test(name) ? undefined : `folder-${folderId.slice(0, 20)}`;
  const { project } = await requestProject(gateway, token, "/api/projects", projectResponse, {
    mode: "folder", name, path: folder, slug, clientRequestId: `req_cli_project_${folderId}`,
  });
  if (!isAbsolute(project.localPath) || relative(folder, project.localPath) !== "") {
    throw new FolderCommandError("The gateway returned a project for a different folder.", "unavailable");
  }
  if (initializeGit) {
    try {
      if (await resolveLocalFolder(folder) !== folder) throw new FolderCommandError("The folder moved.");
      await exec("git", ["-C", folder, "init", "--quiet"], { env, timeout: 10_000 });
    } catch (error: unknown) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "invalid_request") {
        throw new FolderCommandError("The project was registered, but the folder moved before Git could be initialized.", "git_failed");
      }
      throw new FolderCommandError("The project was registered, but Git initialization failed. Run the command again to retry.", "git_failed");
    }
  }
  try {
    const board = await requestProject(gateway, token, `/api/projects/${project.slug}/board/settings`, BoardSettingsResponseSchema);
    if (board.settings.projectId !== project.id) throw new FolderCommandError("The board belongs to a different project.", "unavailable");
  } catch (error: unknown) {
    const code = error instanceof FolderCommandError ? error.code : "unavailable";
    throw new FolderCommandError("The project was registered, but its board could not be prepared. Run the command again to retry.", code);
  }
  return project.slug;
}

export const projectCommand = defineCommand({
  meta: { name: "project", description: "Manage projects on this computer" },
  subCommands: {
    init: defineCommand({
      meta: { name: "init", description: "Register a folder as a Matrix project, initialize Git and prepare its board" },
      args: {
        path: folderArg,
        profile: { type: "string", required: false, description: "CLI profile for this computer's local gateway" },
        gateway: { type: "string", required: false, description: "Local gateway URL override" },
        dev: { type: "boolean", required: false, default: false, description: "Use the local development profile" },
      },
      async run({ args }) {
        try {
          const slug = await initProject(args);
          console.log(`Matrix project ready: ${slug}`);
        } catch (error: unknown) {
          reportFolderCommandError(error);
        }
      },
    }),
  },
});
