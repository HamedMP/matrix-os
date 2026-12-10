/**
 * `sharing.openDialog({ ref })` (spec 2789 B1, for WS-10, open question 31): opens the one share
 * dialog for an app or file from anywhere in the renderer. Share hosts (app window headers, the
 * Files explorer) register with `useShareDialogRequests`; `openShareDialog` returns false when no
 * host for that ref is mounted, so the caller can fall back (for example, open the app first).
 */
import { useEffect, useRef } from "react";

export type ShareDialogRef = { kind: "app"; appSlug: string } | { kind: "file"; path: string };

const MAX_HOSTS = 200;
const hosts = new Map<symbol, { matches: (ref: ShareDialogRef) => boolean; open: () => void }>();

function refKey(ref: ShareDialogRef): string {
  return ref.kind === "app" ? `app:${ref.appSlug}` : `file:${ref.path}`;
}

export function openShareDialog(ref: ShareDialogRef): boolean {
  for (const host of [...hosts.values()].reverse()) {
    if (host.matches(ref)) {
      host.open();
      return true;
    }
  }
  return false;
}

/** Registers a mounted share host for `ref`; the newest mount wins when two hosts match. */
export function useShareDialogRequests(ref: ShareDialogRef | null, open: () => void): void {
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const key = ref ? refKey(ref) : null;
  useEffect(() => {
    if (!key) return;
    const id = Symbol(key);
    if (hosts.size >= MAX_HOSTS) hosts.delete(hosts.keys().next().value!);
    hosts.set(id, { matches: (candidate) => refKey(candidate) === key, open: () => openRef.current() });
    return () => {
      hosts.delete(id);
    };
  }, [key]);
}
