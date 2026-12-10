import { z } from "zod/v4";
import { projectFolderName, safeHomeRelativeFolder } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "./gateway";

// Web Studio's New project (Figma L5.1/L5.2) over the gateway routes Electron uses. The gateway bounds a clone at five
// minutes; waiting slightly longer lets its own timeout error win.
const CLONE_TIMEOUT_MS = 310_000;
const CREATE_TIMEOUT_MS = 30_000;

/** `worktreePerTask` (ENG-760): sent on every create request when chosen; omitted keeps the existing launch behavior. */
export type WebNewProjectRequest =
  | { kind: "clone"; url: string; requestId: string; worktreePerTask?: boolean }
  /** `folder`: parent folder relative to home; "" or absent = the default ~/projects. */
  | { kind: "scratch"; name: string; folder?: string; requestId: string; worktreePerTask?: boolean };

export type WebNewProjectResult =
  | { ok: true; project: { slug: string; id?: string } }
  | { ok: false; message: string };

const CreatedSchema = z.object({
  project: z.object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    id: z.string().min(1).max(200).optional(),
  }),
});

const ErrorSchema = z.object({
  error: z.union([z.string().max(64), z.object({ code: z.string().max(64) })]),
});

function failureMessage(kind: WebNewProjectRequest["kind"], code: string | null): string {
  switch (code) {
    case "slug_conflict":
      return "A project with that name already exists. Choose a different name.";
    case "github_auth_required":
      return "GitHub isn't connected on this computer. Sign in from the terminal, then try again.";
    case "github_ssh_setup_required":
      return "Open Settings → Connect Apps → GitHub Developer to finish SSH setup, then try again.";
    case "invalid_repository_url":
      return "That doesn't look like a GitHub repository link.";
    case "folder_conflict":
      return "A folder with that name already exists there.";
    case "invalid_parent":
      return "That folder isn't available. Pick a folder in your home, like ~/code.";
    case "project_requires_git":
      return "Choose an empty folder or a Git repository with a commit.";
    default:
      return kind === "clone" ? "Couldn't clone the repository. Check the link and try again." : "Couldn't create the project. Try again.";
  }
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const parsed = ErrorSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    return typeof parsed.data.error === "string" ? parsed.data.error : parsed.data.error.code;
  } catch (error: unknown) {
    console.warn("[studio] new project error body unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

type Post = { ok: true; response: Response } | { ok: false; message: string };

async function post(fetchImpl: typeof fetch, url: string, body: unknown, timeoutMs: number, kind: WebNewProjectRequest["kind"]): Promise<Post> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error: unknown) {
    console.warn("[studio] new project request failed", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, message: "Couldn't reach your Matrix computer. Check the connection and try again." };
  }
  if (response.ok) return { ok: true, response };
  const code = await errorCode(response);
  console.warn("[studio] new project refused", response.status, code ?? "unknown");
  return { ok: false, message: failureMessage(kind, code) };
}

const FolderSchema = z.object({ path: z.string().min(1).max(4096) });

/**
 * Clones a GitHub repository or creates an empty project on this computer; a scratch project with a Folder is made
 * exclusively there (mkdir) and then bound as a folder project. Messages are app copy, never the server's.
 */
export async function createWebProject(
  request: WebNewProjectRequest,
  options: { gatewayUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<WebNewProjectResult> {
  const gatewayUrl = options.gatewayUrl ?? getGatewayUrl();
  const fetchImpl = options.fetchImpl ?? fetch;
  const worktree = request.worktreePerTask !== undefined ? { worktreePerTask: request.worktreePerTask } : {};
  let sent: Post;
  if (request.kind === "clone") {
    sent = await post(fetchImpl, `${gatewayUrl}/api/projects/clone`, {
      url: request.url, displayName: request.url.split("/").pop() ?? request.url, clientRequestId: request.requestId, ...worktree,
    }, CLONE_TIMEOUT_MS, "clone");
  } else if (request.folder) {
    const made = await post(fetchImpl, `${gatewayUrl}/api/projects/mkdir`, {
      name: projectFolderName(request.name), parent: request.folder, clientRequestId: request.requestId,
    }, CREATE_TIMEOUT_MS, "scratch");
    if (!made.ok) return made;
    const folder = FolderSchema.safeParse(await made.response.json().catch((error: unknown) => {
      console.warn("[studio] new project folder answer unreadable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }));
    if (!folder.success) return { ok: false, message: "Couldn't create the folder. Try again." };
    sent = await post(fetchImpl, `${gatewayUrl}/api/projects`, {
      name: request.name, mode: "folder", path: folder.data.path, clientRequestId: `${request.requestId}_bind`, ...worktree,
    }, CREATE_TIMEOUT_MS, "scratch");
  } else {
    sent = await post(fetchImpl, `${gatewayUrl}/api/projects`, {
      name: request.name, mode: "scratch", clientRequestId: request.requestId, ...worktree,
    }, CREATE_TIMEOUT_MS, "scratch");
  }
  if (!sent.ok) return sent;
  const response = sent.response;
  let created: z.infer<typeof CreatedSchema>["project"];
  try {
    const parsed = CreatedSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.warn("[studio] new project answer missing a project slug");
      return { ok: false, message: "Couldn't create the project. Try again." };
    }
    created = parsed.data.project;
  } catch (error: unknown) {
    console.warn("[studio] new project answer unreadable", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, message: "Couldn't create the project. Try again." };
  }
  return { ok: true, project: created.id ? { slug: created.slug, id: created.id } : { slug: created.slug } };
}

/**
 * The sidebar's inline New folder (slice 1d) on this computer: the same exclusive `POST /api/projects/mkdir` New project
 * uses, under `parent` ("" = the route's default ~/projects). Resolves to the canonical home-relative folder, or the
 * route's error code ("offline" when unreachable, null when unknown); never the server's message.
 */
export async function createWebFolder(
  input: { name: string; parent: string; requestId: string },
  signal: AbortSignal,
  options: { gatewayUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; folder: string } | { ok: false; code: string | null }> {
  const gatewayUrl = options.gatewayUrl ?? getGatewayUrl();
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${gatewayUrl}/api/projects/mkdir`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: input.name, ...(input.parent ? { parent: input.parent } : {}), clientRequestId: input.requestId }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(CREATE_TIMEOUT_MS)]),
    });
  } catch (error: unknown) {
    console.warn("[studio] new folder request failed", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, code: "offline" };
  }
  if (!response.ok) {
    const code = await errorCode(response);
    console.warn("[studio] new folder refused", response.status, code ?? "unknown");
    return { ok: false, code };
  }
  const parsed = FolderSchema.safeParse(await response.json().catch((error: unknown) => {
    console.warn("[studio] new folder answer unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }));
  const folder = parsed.success ? safeHomeRelativeFolder(parsed.data.path) : null;
  if (!folder) console.warn("[studio] new folder answer missing a canonical folder");
  return folder ? { ok: true, folder } : { ok: false, code: null };
}
