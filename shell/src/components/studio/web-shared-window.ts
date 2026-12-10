import { StudioTabRefSchema, type StudioSharedTabRef } from "@matrix-os/contracts/studio";
import { mergeStudioSharedRef, parseStudioSharedPath, studioSharedPath } from "@matrix-os/ui/studio";
import { useWindowManager } from "@/hooks/useWindowManager";

/**
 * Spec 2789 §19 (ENG-767): Web Studio's shared-item tabs. A Web window keeps only a path, so a shared tab's window path
 * encodes its full ref (`__shared__:kind=…&scope=…`); the window layout persists it and a reload restores it
 * (isRestorableBuiltInAppPath). One window per scope, matching the contract's `shared|<scopeId>` tab key.
 */

function replaceWindowPath(id: string, path: string): void {
  useWindowManager.getState().setWindows((windows) => windows.map((win) => (win.id === id ? { ...win, path } : win)));
}

/**
 * Opens or focuses the scope's one window through `open` (Web Studio's window opener); a newer generation updates
 * that window's path in place, keeping an established terminal incarnation; an older one never rolls it back.
 */
export function openWebSharedWindow(ref: StudioSharedTabRef, title: string, open: (name: string, path: string) => void): void {
  const existing = useWindowManager.getState().windows.find((win) => parseStudioSharedPath(win.path)?.scopeId === ref.scopeId);
  const current = existing ? parseStudioSharedPath(existing.path) : null;
  const next = current ? mergeStudioSharedRef(current, ref) : ref;
  const path = existing && next === current ? existing.path : studioSharedPath(next);
  if (!path) {
    console.warn("[studio] refused an invalid shared tab ref");
    return;
  }
  if (existing && path !== existing.path) replaceWindowPath(existing.id, path);
  open(existing?.title ?? title, path);
}

/** ENG-570: a shared terminal window's bound incarnation, written into its saved path. */
export function bindWebSharedTerminal(windowId: string, incarnation: string): void {
  const win = useWindowManager.getState().windows.find((candidate) => candidate.id === windowId);
  const current = win ? parseStudioSharedPath(win.path) : null;
  if (!win || current?.resourceKind !== "terminal") return;
  const next = StudioTabRefSchema.safeParse({ ...current, terminalIncarnation: incarnation });
  const path = next.success && next.data.kind === "shared" ? studioSharedPath(next.data) : null;
  if (path && path !== win.path) replaceWindowPath(win.id, path);
}
