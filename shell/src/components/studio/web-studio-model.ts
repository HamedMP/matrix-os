import { studioChatFacts } from "@matrix-os/ui/studio";
import { parseStudioSharedPath, relativeAge, tabSurfaceMeta, type TreeChat, type TreeComputer, type TreeSession, type TabView } from "@matrix-os/ui/studio";
import { isStudioBuiltinPath, StudioComputerIdSchema, StudioProjectIdSchema, type StudioTabKind, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { AppWindow } from "@/hooks/useWindowManager";
import { chatRowFailureReason, chatRowStudioStatus, type ChatNavigationRecord } from "@matrix-os/ui";
import { useMemo } from "react";
import { createStore, useStore } from "zustand";

/** Web windows keep only a path; the last ref opened per built-in path keeps its instance (D68 scope chip). */
const MAX_REMEMBERED_REFS = 64;
type BuiltinRef = Extract<StudioTabRef, { kind: "builtin" }>;
const builtinRefs = createStore<readonly BuiltinRef[]>(() => []);

export function rememberWebBuiltinRef(ref: StudioTabRef): void {
  if (ref.kind !== "builtin") return;
  builtinRefs.setState((current) => [...current.filter((entry) => entry.path !== ref.path).slice(1 - MAX_REMEMBERED_REFS), ref], true);
}

const SPACE_PATH = "__space__";
export const WEB_HOSTED_PROJECT_WINDOW_PREFIX = "__project__:";
type HostedProjectRef = Extract<StudioTabRef, { kind: "project" }>;
const OWNER_SPACE_TOKEN = /^user-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{16}$/;

/** A durable locator. Restoring it does not authorize a read on either this runtime or the current document. */
export function webHostedProjectWindowPath({ computerId, projectId }: HostedProjectRef): string | null {
  return computerId.startsWith("computer:") && StudioComputerIdSchema.safeParse(computerId).success && StudioProjectIdSchema.safeParse(projectId).success
    ? `${WEB_HOSTED_PROJECT_WINDOW_PREFIX}${computerId}:${projectId}` : null;
}

export function webHostedProjectWindowRef(path: string): HostedProjectRef | null {
  if (!path.startsWith(WEB_HOSTED_PROJECT_WINDOW_PREFIX)) return null;
  const locator = path.slice(WEB_HOSTED_PROJECT_WINDOW_PREFIX.length);
  const end = locator.lastIndexOf(":");
  const ref = { kind: "project" as const, computerId: locator.slice(0, end), projectId: locator.slice(end + 1) };
  return webHostedProjectWindowPath(ref) === path ? ref : null;
}

export function webBuiltinWindowPath(ref: BuiltinRef): string {
  const token = ref.path === SPACE_PATH ? ref.params?.space : undefined;
  return token && OWNER_SPACE_TOKEN.test(token) ? `${SPACE_PATH}:${token}` : ref.path;
}

export function webOwnerSpaceWindowRef(path: string, computerId: string): BuiltinRef | null {
  const prefix = `${SPACE_PATH}:`;
  if (!path.startsWith(prefix)) return null;
  const token = path.slice(prefix.length);
  return OWNER_SPACE_TOKEN.test(token) ? { kind: "builtin", computerId, path: SPACE_PATH, params: { space: token } } : null;
}

/**
 * The Studio ref for a Web window, so its registered surface's D68 rail and scope apply. A shared item's window path
 * carries its whole ref (ENG-767, `__shared__:…`), so it survives a reload.
 */
function resolveWebWindowRef(path: string, computerId: string, builtin?: BuiltinRef): StudioTabRef | null {
  const project = webHostedProjectWindowRef(path);
  if (project) return project;
  const ownerSpace = webOwnerSpaceWindowRef(path, computerId);
  if (ownerSpace) return ownerSpace;
  const shared = parseStudioSharedPath(path);
  if (shared) return shared;
  if (!isStudioBuiltinPath(path)) return null;
  return builtin ?? { kind: "builtin", computerId, path };
}

export function webWindowRef(path: string, computerId: string): StudioTabRef | null {
  return resolveWebWindowRef(path, computerId, builtinRefs.getState().find((entry) => entry.path === path));
}

/** A reused window can change its ref even when its path and display title stay the same. */
export function useWebWindowRef(path: string | undefined, computerId: string): StudioTabRef | null {
  const builtin = useStore(builtinRefs, (refs) => refs.find((entry) => entry.path === path));
  return useMemo(() => path ? resolveWebWindowRef(path, computerId, builtin) : null, [path, computerId, builtin]);
}

export function windowTabKind(path: string): StudioTabKind {
  if (path.startsWith("__terminal__")) return "terminal";
  if (path === "__chat__") return "chat";
  if (parseStudioSharedPath(path)) return "shared";
  if (webHostedProjectWindowRef(path)) return "project";
  if (path.startsWith("__")) return "builtin";
  return "app";
}

function sessionKind(path: string): TreeSession["kind"] {
  const kind = windowTabKind(path);
  return kind === "terminal" ? "terminal" : kind === "chat" ? "chat" : "agent";
}

/** Web windows are Studio tabs (R26): open ↔ tab, minimized ↔ background tab, same order. */
export function webTabViews(windows: readonly AppWindow[], computer: TabView["computer"], computerId = "computer:primary"): TabView[] {
  return windows.map((win) => ({
    id: win.id, title: win.title, kind: windowTabKind(win.path), badge: "none", computer,
    ...(() => { const meta = tabSurfaceMeta(webWindowRef(win.path, computerId)); return { scope: meta.scope, icon: meta.icon }; })(),
  }));
}

export interface WebComputerInput { id: string; label: string; connected: boolean; windows: readonly AppWindow[] }

/** The Web sidebar for the current computer: what is open now; per-computer data arrives with B1. */
export function webCurrentComputer(input: WebComputerInput): TreeComputer {
  const sessions: TreeSession[] = input.windows.map((win) => ({
    id: win.id, title: win.title, kind: sessionKind(win.path), status: "idle", meta: win.minimized ? "background" : "open",
  }));
  return {
    id: input.id, label: input.label, kind: "matrix", connection: input.connected ? "connected" : "offline",
    projects: sessions.length > 0 ? [{ id: "__open__", name: "Open now", sessions }] : [],
  };
}

/**
 * Sidebar slice 1b: `updatedAt` lets the sidebar drop Idle/Done chats older than 7 days and shelve old ones as idle.
 * With `computerId`, each row names the computer that owns it, so its row menu (L10.1) acts on that computer only.
 */
export function webChats(conversations: ReadonlyArray<{ id: string; preview: string; updatedAt: number; canonicalRecord?: ChatNavigationRecord }>, limit = 50, now = Date.now(), computerId?: string): Array<TreeChat & { updatedAt?: string; lastReplyAt?: string | null; failureReason?: string }> {
  return [...conversations].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
    .map((c) => {
      const updatedAt = Number.isFinite(c.updatedAt) && Math.abs(c.updatedAt) <= 8.64e15 ? new Date(c.updatedAt).toISOString() : undefined;
      // Figma 3b.2: each chat row shows how long ago it changed ("1h").
      const meta = updatedAt ? relativeAge(updatedAt, now) : undefined;
      // Figma 3b.2: the row's status (needs you, working, done, failed) from the chat record, idle without one.
      const status = c.canonicalRecord ? chatRowStudioStatus(c.canonicalRecord, c.canonicalRecord.readState) : "idle";
      // Until-reply snoozes wake on the agent's reply, never on the owner's activity (WS-5): the gateway's reply time.
      const lastReplyAt = c.canonicalRecord?.lastReplyAt;
      // Figma 97.9: the Inbox's red subline for a failed chat, reviewed copy from the latest run's failure (WS-5).
      const failureReason = c.canonicalRecord ? chatRowFailureReason(c.canonicalRecord) : undefined;
      return {
        ...(c.canonicalRecord ? studioChatFacts(c.canonicalRecord) : {}),
        id: c.id, title: c.preview.trim().slice(0, 80) || "New chat", status, ...(meta ? { meta } : {}), ...(updatedAt ? { updatedAt } : {}),
        ...(lastReplyAt !== undefined ? { lastReplyAt } : {}), ...(failureReason ? { failureReason } : {}),
        ...(computerId ? { ref: { kind: "chat" as const, computerId, chatId: c.id } } : {}),
      };
    });
}
