import { isStudioSpacePageRef, studioProjectPageId, studioProjectPageRef, type TreeChat, type TreeComputer, type TreeSession, type TabView } from "@matrix-os/ui/studio";
import type { StudioTabKind, StudioTabRef } from "@matrix-os/contracts/studio";
import type { AppWindow } from "@/hooks/useWindowManager";

export function webBuiltinTabRef(win: AppWindow) {
  return win.studioBuiltinRef ?? webHostedProjectWindowRef(win.path) ?? { kind: "builtin" as const, computerId: "local", path: win.path };
}

export function windowTabKind(path: string): StudioTabKind {
  if (path.startsWith("__terminal__")) return "terminal";
  if (path === "__chat__") return "chat";
  if (webHostedProjectWindowRef(path)) return "project";
  if (path.startsWith("__")) return "builtin";
  return "app";
}

function sessionKind(path: string): TreeSession["kind"] {
  const kind = windowTabKind(path);
  return kind === "terminal" ? "terminal" : kind === "chat" ? "chat" : "agent";
}

/** Web windows are Studio tabs (R26): open ↔ tab, minimized ↔ background tab, same order. */
export function webTabViews(windows: readonly AppWindow[], computer: TabView["computer"]): TabView[] {
  return windows.map((win) => ({
    id: win.id, title: win.title, kind: windowTabKind(win.path), badge: "none", computer,
    blockTitleReplay: isStudioSpacePageRef(webBuiltinTabRef(win)),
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

export function webChats(conversations: ReadonlyArray<{ id: string; preview: string; updatedAt: number }>, limit = 50): TreeChat[] {
  return [...conversations].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
    .map((c) => ({ id: c.id, title: c.preview.trim().slice(0, 80) || "New chat", status: "idle" as const }));
}

const HOSTED_PROJECT_WINDOW_PREFIX = "__project__:";

/** A durable Project locator encodes the exact runtime and opaque Project ID. */
export function webHostedProjectWindowPath(ref: Extract<StudioTabRef, { kind: "builtin" }>): string | null {
  const projectId = studioProjectPageId(ref);
  return projectId && ref.computerId.startsWith("computer:") ? `${HOSTED_PROJECT_WINDOW_PREFIX}${ref.computerId}:${projectId}` : null;
}

export function webHostedProjectWindowRef(path: string) {
  if (!path.startsWith(HOSTED_PROJECT_WINDOW_PREFIX)) return null;
  const locator = path.slice(HOSTED_PROJECT_WINDOW_PREFIX.length);
  const end = locator.lastIndexOf(":");
  if (end < 0) return null;
  const ref = studioProjectPageRef(locator.slice(end + 1), locator.slice(0, end));
  return ref && webHostedProjectWindowPath(ref) === path ? ref : null;
}
