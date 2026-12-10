import { tabSurfaceMeta, type TreeChat, type TreeComputer, type TreeSession, type TabView } from "@matrix-os/ui/studio";
import { isStudioBuiltinPath, type StudioTabKind, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { AppWindow } from "@/hooks/useWindowManager";

/** Web windows keep only a path; the last ref opened per built-in path keeps its instance (D68 scope chip). */
const MAX_REMEMBERED_REFS = 64;
const builtinRefs = new Map<string, Extract<StudioTabRef, { kind: "builtin" }>>();

export function rememberWebBuiltinRef(ref: StudioTabRef): void {
  if (ref.kind !== "builtin") return;
  builtinRefs.delete(ref.path);
  builtinRefs.set(ref.path, ref);
  if (builtinRefs.size > MAX_REMEMBERED_REFS) builtinRefs.delete(builtinRefs.keys().next().value!);
}

/** The Studio ref for a Web window, so its registered surface's D68 rail and scope apply. */
export function webWindowRef(path: string, computerId: string): StudioTabRef | null {
  if (!isStudioBuiltinPath(path)) return null;
  return builtinRefs.get(path) ?? { kind: "builtin", computerId, path };
}

export function windowTabKind(path: string): StudioTabKind {
  if (path.startsWith("__terminal__")) return "terminal";
  if (path === "__chat__") return "chat";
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

interface WebChatRowInput { id: string; preview: string; updatedAt: number; canonicalRecord?: { chat: { userState?: { pinned?: boolean } } } }

/** The sidebar's Pinned and Chats (Figma 3b.2) for this computer, newest first; each row names its computer (L10.1 menu). */
export function webChats(conversations: ReadonlyArray<WebChatRowInput>, computerId: string, limit = 50): { pinned: TreeChat[]; chats: TreeChat[] } {
  const rows = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  const row = (c: WebChatRowInput): TreeChat => ({ id: c.id, title: c.preview.trim().slice(0, 80) || "New chat", status: "idle", ref: { kind: "chat", computerId, chatId: c.id } });
  const pinned = (c: WebChatRowInput) => c.canonicalRecord?.chat.userState?.pinned === true;
  return { pinned: rows.filter(pinned).slice(0, limit).map(row), chats: rows.filter((c) => !pinned(c)).slice(0, limit).map(row) };
}
