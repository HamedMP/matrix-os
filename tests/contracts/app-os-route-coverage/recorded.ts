import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isNamedByGateway, type Registrations } from "./gateway-routes.js";

/** A route the scanner cannot follow, with text that must still be in the client file that uses it. */
export interface RecordedRoute { route: string; file: string; snippet: string }

const record = (file: string, snippet: string, routes: string[]): RecordedRoute[] => routes.map((route) => ({ route, file, snippet }));

const SPEECH_WEB = "packages/ui/src/speech/browser-client.ts";
const SPEECH_MOBILE = "apps/mobile/lib/speech/client.ts";
const PLAN_POLL = "desktop/src/main/chatgpt-plan/poll-delivery.ts";
const SHARED_CHAT = "packages/ui/src/collaboration/SharedChatControls.tsx";
const COLLABORATION_MOBILE = "apps/mobile/lib/requests/collaboration.ts";
const BROWSER_ENDPOINTS = ["browser-status", "browser-session", "browser-control", "browser-automation"];
const AI_REQUEST_ACTIONS = ["cancel", "retry"].map((action) => `/api/collaboration/scopes/:p/chat/requests/:p/${action}`);

export const RECORDED_ROUTES: readonly RecordedRoute[] = [
  // The path is a property of a request object
  ...record(SPEECH_WEB, 'path: "/capabilities"', ["/api/speech/capabilities"]),
  ...record(SPEECH_MOBILE, 'path: "/capabilities"', ["/api/speech/capabilities"]),
  ...record(SPEECH_WEB, "path: `/transcriptions/${", ["/api/speech/transcriptions/:p"]),
  ...record(SPEECH_MOBILE, "path: `/transcriptions/${", ["/api/speech/transcriptions/:p"]),
  // The path is changed with replace()
  ...record("packages/ui/src/collaboration/useCollaborativeAppSharing.ts", "`${sharePath}/preflight`", ["/api/collaboration/apps/:p/share/preflight"]),
  ...record("desktop/src/renderer/src/features/files/use-inspector-file-actions.tsx", '.replace("/metadata?", "/directory?")', ["/api/file-previews/directory"]),
  // A part of the path arrives from another file
  ...record(PLAN_POLL, "deps.post('capabilities'", ["/api/chatgpt-plan/device/capabilities"]),
  ...record(PLAN_POLL, "deps.post('poll-v2'", ["/api/chatgpt-plan/device/poll-v2"]),
  ...BROWSER_ENDPOINTS.flatMap((name) => record("packages/ui/src/browser/use-browser-surface.ts", `browserRequest(endpoint.appBase, "${name}"`, [`/apps/browser-lab/api/${name}`])),
  ...record(SHARED_CHAT, 'action: "cancel" | "retry"', AI_REQUEST_ACTIONS),
  ...record(COLLABORATION_MOBILE, 'action: "cancel" | "retry"', AI_REQUEST_ACTIONS),
];

/**
 * A path the scanner collects from one file although no request uses it: a
 * prefix, or a `:p` that only ever stands for a few words. `covers` lists the
 * real routes, which must be collected or recorded.
 */
export interface ImprecisePath { path: string; file: string; covers: string[] }

const imprecise = (path: string, files: string[], covers: string[]): ImprecisePath[] => files.map((file) => ({ path, file, covers }));

export const IMPRECISE_PATHS: readonly ImprecisePath[] = [
  // The board client uses this base only to build the three request paths below.
  ...imprecise("/api/projects/:p/board", ["packages/ui/src/project-board/http-client.ts"],
    ["attachable-sessions", "members", "settings"].map((suffix) => `/api/projects/:p/board/${suffix}`)),
  ...imprecise("/api/speech", [SPEECH_WEB, SPEECH_MOBILE], ["/api/speech/capabilities", "/api/speech/transcriptions", "/api/speech/transcriptions/:p"]),
  // The full path is /apps/browser-lab/api/<endpoint>
  ...imprecise("/api/:p", ["packages/ui/src/browser/transport.ts"], BROWSER_ENDPOINTS.map((name) => `/apps/browser-lab/api/${name}`)),
  // Only standalone sessions fall back to /panes
  ...imprecise("/api/terminal/workspaces/:p/tabs/:p/panes", ["packages/ui/src/terminal/terminal-pane-request.ts"], ["/api/terminal/sessions/:p/panes"]),
  ...imprecise("/api/chatgpt-plan/device/:p", ["desktop/src/main/chatgpt-plan/peer.ts"],
    ["capabilities", "connect", "disconnect", "poll", "poll-v2", "reply"].map((word) => `/api/chatgpt-plan/device/${word}`)),
  ...imprecise("/api/collaboration/:p", ["packages/ui/src/organization-drive/paging.ts"], ["/api/collaboration/inbox", "/api/collaboration/shared"]),
  ...imprecise("/api/collaboration/runtimes/:p", ["packages/ui/src/collaboration/LegacyResourceAccessButton.tsx", "packages/ui/src/collaboration/direct-client.ts"],
    ["catalog/lookup", "scopes", "scopes/preflight"].map((path) => `/api/collaboration/runtimes/:p/${path}`)),
  ...imprecise("/api/collaboration/scopes/:p/discussion", ["packages/ui/src/collaboration/useSessionDiscussion.ts"],
    ["messages", "user-state"].map((word) => `/api/collaboration/scopes/:p/discussion/${word}`)),
  ...imprecise("/api/collaboration/scopes/:p/:p", [COLLABORATION_MOBILE], ["chat", "project", "terminal"].map((word) => `/api/collaboration/scopes/:p/${word}`)),
  ...imprecise("/api/collaboration/scopes/:p/chat/requests/:p/:p", [SHARED_CHAT, COLLABORATION_MOBILE], AI_REQUEST_ACTIONS),
  ...imprecise("/ws/collaboration/direct/scopes/:p/:p", ["apps/mobile/lib/collaboration-direct.ts"],
    ["events", "terminal"].map((word) => `/ws/collaboration/direct/scopes/:p/${word}`)),
];

/** The collected routes with the recorded ones, and without the imprecise paths. */
export function applyRecords(
  collected: ReadonlyMap<string, readonly string[]>,
  recorded: readonly RecordedRoute[] = RECORDED_ROUTES,
  dropped: readonly ImprecisePath[] = IMPRECISE_PATHS,
): Map<string, string[]> {
  const routes = new Map([...collected].map(([route, files]): [string, string[]] => [
    route, files.filter((file) => !dropped.some((entry) => entry.path === route && entry.file === file)),
  ]));
  for (const { route, file } of recorded) routes.set(route, [...(routes.get(route) ?? []), file]);
  return new Map([...routes].filter(([, files]) => files.length > 0));
}

async function readClient(root: string, file: string): Promise<string | null> {
  try { return await readFile(join(root, file), "utf8"); }
  catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

/** `collected` is what the scanner finds by itself. */
export async function findRecordProblems(
  root: string,
  collected: ReadonlyMap<string, readonly string[]>,
  recorded: readonly RecordedRoute[] = RECORDED_ROUTES,
): Promise<string[]> {
  const problems = await Promise.all(recorded.map(async ({ route, file, snippet }) => {
    const source = await readClient(root, file);
    return [
      ...(source === null ? [`Missing file ${file} for recorded route ${route}`] : []),
      ...(source !== null && (snippet.trim() === "" || !source.includes(snippet)) ? [`Snippet for recorded route ${route} is not in ${file}`] : []),
      ...(collected.has(route) ? [`The scanner finds ${route} by itself: remove the record`] : []),
    ];
  }));
  return problems.flat();
}

export function findImprecisePathProblems(
  collected: ReadonlyMap<string, readonly string[]>,
  registrations: Registrations,
  recorded: readonly RecordedRoute[] = RECORDED_ROUTES,
  dropped: readonly ImprecisePath[] = IMPRECISE_PATHS,
): string[] {
  const routes = applyRecords(collected, recorded, dropped);
  return dropped.flatMap(({ path, file, covers }) => [
    ...(collected.get(path)?.includes(file) ? [] : [`Stale imprecise path ${path} in ${file}`]),
    ...(isNamedByGateway(path, registrations) ? [`The gateway registers ${path}: classify it instead`] : []),
    ...(covers.length === 0 ? [`No real route replaces ${path}`] : []),
    ...covers.filter((route) => !routes.has(route)).map((route) => `${route} replaces ${path} but is not collected or recorded`),
  ]);
}
