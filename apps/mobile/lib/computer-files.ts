import {
  canonicalChatFileScope,
  resolveChatMessageLink,
  type CanonicalChatDetailResponse,
  type FileResourceRef,
} from "@matrix-os/contracts";

import type { ProjectSummary } from "@/lib/requests/projects";

/** A file or folder as the app names it: in the owner's home, or in the folder of a project or worktree. */
export interface ComputerFile {
  path: string;
  projectId?: string;
  worktreeId?: string;
}

/** Where the gateway finds it. Projects go by their slug there. */
export type FilePlace = Extract<FileResourceRef, { kind: "home" | "project" }>;

const HOME_FOLDER = "/home/matrix/home/";
const OWNER_PATH = /^(?:file:\/\/)?(?:\/home\/matrix\/home\/|~\/|\/files\/)/i;
/** `#section` or `#L42` after a file name. A `#` anywhere else belongs to the path. */
const FRAGMENT = /^(.*\.[A-Za-z0-9]{1,12}(?::\d+){0,2})#[^/]*$/;
/** A folder may be written with a slash at its end, which is not part of its path. */
const FOLDER_SLASH = /([^/~])\/$/;
/**
 * The folder the computer makes for a chat without a project, where its agent
 * works. The gateway names it only beside the commands an agent ran.
 */
const CHAT_FOLDER = /^Working directory: (?:~|\/home\/matrix\/home)\/(temporary\/root-chat-workspaces\/sess_[A-Za-z0-9_-]{1,128})(?:\/|$)/;
/** A folder and a name with an extension, perhaps with a line: what Desktop takes for a file in code. */
const FILE_CODE = /^\S*\/[^\s/]+\.[A-Za-z0-9]{1,12}(?::\d+){0,2}$/;

/**
 * The path a link names, by the contract's rules: only a relative path or one in
 * the owner's home, never another scheme, another absolute path or a `..`.
 * `fromHome` says that the link names the home itself rather than leaving open
 * which folder it starts in.
 */
function readFileLink(target: string): { path: string; fromHome: boolean } | null {
  const written = target.trim();
  if (written.startsWith("#")) return null;
  const address = (FRAGMENT.exec(written)?.[1] ?? written).replace(FOLDER_SLASH, "$1");
  const link = resolveChatMessageLink(address);
  if (link?.kind !== "file") return null;
  // The contract decoded it already, so this cannot throw.
  return { path: link.path, fromHome: OWNER_PATH.test(decodeURIComponent(address)) };
}

/** Whether a link in a chat names a file that may be opened. */
export function isChatFileLink(target: string): boolean {
  return readFileLink(target) !== null;
}

/** Whether code in a chat names such a file. A bare name does not say where it is, so it stays code. */
export function isChatFileCode(code: string): boolean {
  return FILE_CODE.test(code) && isChatFileLink(code);
}

/**
 * Whether code in a Markdown file names a file. People write those paths from
 * the top of a project rather than from the file, so only one that names the
 * home can be followed.
 */
export function isDocumentFileCode(code: string): boolean {
  return FILE_CODE.test(code) && readFileLink(code)?.fromHome === true;
}

/** The chat's own folder, as the commands of one of these runs name it. The first run that names one decides. */
function chatFolder(detail: CanonicalChatDetailResponse, runIds: readonly string[]): string | undefined {
  for (const runId of runIds) {
    for (const activity of detail.activities) {
      if (activity.type !== "agent.activity" || activity.runId !== runId) continue;
      const folder = CHAT_FOLDER.exec(activity.detail ?? "")?.[1];
      if (folder) return folder;
    }
  }
  return undefined;
}

/**
 * The file a link in a reply opens. A relative path starts where the reply was
 * written: the project or worktree of its run, which stays the same when the
 * chat moves, or the folder of a chat without a project. When a chat names no
 * such folder, it starts in the home, as on Desktop. Null when that is not known.
 */
export function resolveChatFile(
  target: string,
  detail: CanonicalChatDetailResponse | null,
  messageId: string,
): ComputerFile | null {
  const link = readFileLink(target);
  if (!link) return null;
  const { path } = link;
  if (link.fromHome) return { path };
  const runId = detail?.messages.find((message) => message.id === messageId)?.runId;
  const position = detail?.runs.findIndex((run) => run.id === runId) ?? -1;
  const root = detail?.runs[position]?.executionRoot;
  if (root && root.kind !== "bot_workspace") {
    return { path, projectId: root.projectId, ...(root.kind === "worktree" ? { worktreeId: root.worktreeId } : {}) };
  }
  const scope = canonicalChatFileScope(detail);
  if (detail && position >= 0 && !root) {
    const runIds = detail.runs.map((run) => run.id);
    // A chat keeps its folder, so a run without commands of its own shares it with the runs around it.
    const nearest = scope.kind === "home"
      ? [...runIds.slice(0, position + 1).reverse(), ...runIds.slice(position + 1)]
      : runIds.slice(position, position + 1);
    const folder = chatFolder(detail, nearest);
    if (folder) return { path: `${folder}/${path}` };
  }
  if (scope.kind === "home") return { path };
  if (scope.kind === "unavailable" || root) return null;
  return { path, projectId: scope.projectId, ...(scope.worktreeId ? { worktreeId: scope.worktreeId } : {}) };
}

/**
 * The file a link in a Markdown file opens. A relative path starts in that
 * file's folder and may go up with `../`, but never out of the home or project.
 */
export function resolveDocumentLink(target: string, document: ComputerFile): ComputerFile | null {
  const written = target.trim();
  const steps = /^(?:\.{1,2}\/)*/.exec(written)![0];
  const link = readFileLink(written.slice(steps.length));
  if (!link || (link.fromHome && steps)) return null;
  if (link.fromHome) return { path: link.path };
  const folder = document.path.split("/").slice(0, -1);
  const up = steps.split("/").filter((step) => step === "..").length;
  if (up > folder.length) return null;
  return { ...document, path: [...folder.slice(0, folder.length - up), link.path].join("/") };
}

/** Where a file is on the computer. Null when its project is not in the list. */
export function locateFile(file: ComputerFile, projects: readonly ProjectSummary[]): FilePlace | null {
  const { path, projectId, worktreeId } = file;
  if (projectId === undefined) return { kind: "home", path };
  const project = projects.find((candidate) => candidate.id === projectId);
  if (!project) return null;
  // A project kept in the home is there under the same path as in Files, with all that Files offers.
  if (!worktreeId && project.localPath?.startsWith(HOME_FOLDER)) {
    const folder = project.localPath.slice(HOME_FOLDER.length).replace(/\/+$/, "");
    return { kind: "home", path: folder ? `${folder}/${path}` : path };
  }
  return { kind: "project", projectId: project.slug, ...(worktreeId ? { worktreeId } : {}), path };
}

/**
 * Whether a file or folder in the home may be renamed or moved to the Trash:
 * not what the computer keeps for itself. The same as Desktop's rule; the
 * gateway has the last word.
 */
export function canChangeFile(path: string): boolean {
  if (!path || path.length > 4_096 || /[\\\u0000-\u001f\u007f]|\/\//.test(path)) return false;
  const [top = "", second = ""] = path.split("/");
  if (top.startsWith(".") || top === "system" || top === "agents" || path === "data") return false;
  return top !== "data" || (second !== "browser-profiles" && second !== "app-gallery-staging");
}

export function fileName(path: string): string {
  return path.split("/").at(-1) ?? path;
}

/** What the screen of a file or folder is called, from its route. */
export function fileScreenTitle(params: Partial<Record<"name" | "path", string | string[]>> = {}): string {
  return [params.name].flat()[0] || fileName([params.path].flat().join("/"));
}

/** The screen that shows a file. */
export function computerFileRoute(file: ComputerFile) {
  return { pathname: "/file-browser/file", params: { name: fileName(file.path), ...file } } as const;
}
