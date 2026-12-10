import { STUDIO_SLOT_PATTERN } from "@matrix-os/contracts/studio";
import { parseStudioSharedPath, type ActiveTabScope } from "@matrix-os/ui/studio";

export interface WebPanelScopeInput {
  /** This page's computer (`webRuntimeComputerId`). */
  computerId: string;
  activeWindow: { path: string } | undefined;
  /** The terminal the Studio sidebar opened (`workspaceId:tabId`), shown in the `__terminal__` window. */
  openedTerminal: string | null;
  sessions: ReadonlyArray<{ name: string; projectId?: string }>;
  /** A built-in window's project, from its surface's projectFor (fid-files-office 3h.1: a file's diff tab). */
  builtinProject?: (path: string) => string | null;
}

/**
 * Web's right panel scope (D22): this page's computer, and the active terminal's project. Web serves one
 * computer, so every tab is on it; an app window names itself, a built-in other than Terminal has the project its
 * surface declares, if any.
 */
export function webPanelScope({ computerId, activeWindow, openedTerminal, sessions, builtinProject }: WebPanelScopeInput): ActiveTabScope {
  if (!activeWindow) return { computerId, projectId: null, activeTab: null };
  if (activeWindow.path === "__terminal__") {
    const session = openedTerminal ? sessions.find((entry) => entry.name === openedTerminal) : undefined;
    return { computerId, projectId: session?.projectId ?? null, activeTab: null };
  }
  // ENG-767: a shared item is on another owner's runtime. As on Electron, its panel computer is a synthetic id that
  // matches none of this owner's computers, so nothing (Files, Tests & CI…) falls back to this one; no project.
  const shared = parseStudioSharedPath(activeWindow.path);
  if (shared) return { computerId: `shared:${shared.scopeId}`, projectId: null, activeTab: shared };
  if (activeWindow.path.startsWith("__")) return { computerId, projectId: builtinProject?.(activeWindow.path) ?? null, activeTab: null };
  return { computerId, projectId: null, activeTab: { kind: "app", computerId, path: activeWindow.path } };
}

/**
 * This page's Matrix computer from `GET /api/system/info`: `computer:<runtimeSlot>`, primary when the
 * runtime names no slot. Null for an unreadable answer or an invalid slot, so nothing is bound to a guess.
 */
export function webRuntimeComputerId(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("runtime" in body)) return null;
  const runtime = (body as { runtime?: unknown }).runtime;
  if (typeof runtime !== "object" || runtime === null) return null;
  const slot = (runtime as { runtimeSlot?: unknown }).runtimeSlot;
  if (slot === null || slot === undefined) return "computer:primary";
  return typeof slot === "string" && slot.length <= 32 && STUDIO_SLOT_PATTERN.test(slot) ? `computer:${slot}` : null;
}
