/**
 * Dev server only (renderer.config.ts): which forwarded requests present the door's own Origin.
 *
 * The gateway denies `/api/v1` calls from an Origin it doesn't serve, so API and socket requests
 * from the dev page (127.0.0.1:53xx) present the door's origin. App files must keep the browser's
 * Origin: an app tab is a sandboxed frame (opaque origin), its module scripts are CORS fetches
 * with `Origin: null`, and the gateway answers `access-control-allow-origin: null` only when it
 * sees `null`. Forcing the door origin there makes the browser block every app script (blank tab).
 * Icons are plain images and need no Origin either.
 */
export function presentsDoorOrigin(url: string | undefined): boolean {
  const path = (url ?? "").split("?")[0]!;
  // `/apps/<slug>/…`, `/vm/<handle>/apps/<slug>/…`, `/icons/<slug>.png`, `/vm/<handle>/icons/…`
  return !/^(?:\/vm\/[^/]+)?\/(?:apps|icons)(?:\/|$)/.test(path);
}
