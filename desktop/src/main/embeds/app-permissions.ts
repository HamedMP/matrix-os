import type { Session, WebContents } from "electron";
import { isNavigationAllowed } from "./origin-policy";

const MAX_WHITEBOARD_VIEWS = 32;
const sessionViews = new WeakMap<Session, Map<number, string[]>>();
const RUNTIME_PREFIX = /^\/vm\/[a-zA-Z0-9_-]{1,64}(?:\/~runtime\/[a-zA-Z0-9_-]{1,32})?(?=\/)/;

function getSessionViews(session: Session): Map<number, string[]> {
  const existing = sessionViews.get(session);
  if (existing) return existing;
  const views = new Map<number, string[]>();
  sessionViews.set(session, views);
  function allowsWrite(source: WebContents | null, permission: string, details: { isMainFrame: boolean; requestingUrl?: string }) {
    if (!source || permission !== "clipboard-sanitized-write" || !details?.isMainFrame || !details.requestingUrl) return false;
    const origins = views.get(source.id);
    if (!origins || !isNavigationAllowed(details.requestingUrl, origins)) return false;
    const path = new URL(details.requestingUrl).pathname.replace(RUNTIME_PREFIX, "");
    return path === "/apps/whiteboard/" || path === "/apps/whiteboard";
  }
  session.setPermissionCheckHandler((source, permission, _origin, details) => allowsWrite(source, permission, details));
  session.setPermissionRequestHandler((source, permission, callback, details) => callback(allowsWrite(source, permission, details)));
  return views;
}

export function registerAppPermissions(contents: WebContents, clipboardOrigins: string[] | null): () => void {
  const views = getSessionViews(contents.session);
  if (!clipboardOrigins || views.size >= MAX_WHITEBOARD_VIEWS) return () => undefined;
  const id = contents.id;
  const origins = [...clipboardOrigins];
  views.set(id, origins);
  const release = () => { if (views.get(id) === origins) views.delete(id); };
  contents.on("destroyed", release);
  return release;
}
