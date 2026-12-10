import { buildBridgeScript, withCredentialedAssets, type ThemeVars } from "@/lib/os-bridge";
import { appRuntimeSlugFromIdentity, remoteBrowserSurfaceForPath, type CollaborationParticipant } from "@matrix-os/contracts";
import { isAppDataChangeForIdentity } from "@matrix-os/contracts/app-data";

const LEGACY_NESTED_RUNTIME_APP_SLUGS = new Set([
  "2048",
  "backgammon",
  "chess",
  "minesweeper",
  "snake",
  "solitaire",
  "tetris",
]);

export const APP_IFRAME_SANDBOX = "allow-scripts allow-forms allow-popups allow-downloads";

const APP_IFRAME_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  // Bundled local analysis runs in an opaque-origin Blob worker. The worker
  // inherits this document policy; external worker URLs remain disallowed.
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
].join("; ");

export function appIdentityFromPath(path: string): string {
  const explicit = path.match(/^matrix-app:([a-z0-9][a-z0-9-]{0,63})$/);
  if (explicit) return explicit[1];
  if (path.startsWith("modules/")) return path.split("/")[1];
  return path.replace(/^apps\//, "").replace(/\/(?:dist\/)?index\.html$/, "").replace(/\.html$/, "").replace(/\/$/, "");
}

export { isAppDataChangeForIdentity };

export function appDataChangeMessageForIdentity(identity: string, changedApp: string, key: string) {
  return isAppDataChangeForIdentity(identity, changedApp)
    ? { type: "os:data-change", payload: { app: identity, key } }
    : null;
}

export function extractSlug(path: string): string | null {
  const explicit = path.match(/^matrix-app:([a-z0-9][a-z0-9-]{0,63})$/);
  if (explicit) return explicit[1];
  const topLevel = path.match(/^apps\/([a-z0-9][a-z0-9-]{0,63})(?:\/(?:index\.html)?)?$/);
  if (topLevel) return topLevel[1];

  // Older saved layouts used filesystem paths for migrated bundled games. Only
  // rewrite known migrated slugs; other nested paths still load as files.
  const nestedIndex = path.match(/^apps\/games\/([a-z0-9][a-z0-9-]{0,63})\/index\.html$/);
  if (nestedIndex && LEGACY_NESTED_RUNTIME_APP_SLUGS.has(nestedIndex[1])) {
    return appRuntimeSlugFromIdentity(appIdentityFromPath(path));
  }
  return null;
}

/** Only owner-created app windows expose publishing controls in their shell chrome. */
export function publishingAppSlugFromPath(path: string): string | null {
  if (remoteBrowserSurfaceForPath(path)) return null;
  const slug = extractSlug(path);
  // Default apps keep the Share host: the button shows only while one is still shared.
  return slug === "browser-lab" ? null : slug;
}

export function shouldRenderAppIframe(path: string): boolean {
  return !path.startsWith("__");
}

/**
 * The gateway's mark on GET /files/<page>: "1" when the HTML page is the owner's own, never
 * Matrix Store code (packages/gateway/src/store/served-content.ts, OWNER_PAGE_HEADER).
 */
export const OWNER_PAGE_HEADER = "x-matrix-owner-page";

/**
 * Where the viewer gets what it shows for a path.
 * - `runtime`: an app by slug, read from /apps/<slug>/.
 * - `page`: a legacy file app (an HTML page of the owner's), read from /files/<path>. The gateway
 *   serves that text inert to every request, so the frame is never pointed at it.
 * Both are fetched as text and run in the sandboxed srcdoc frame with the bridge injected.
 * - `file`: anything else is a plain frame load of /files/<path>, which the gateway serves inert.
 */
export type AppDocumentSource =
  | { kind: "runtime" | "page"; url: string; baseHref: string }
  | { kind: "file"; src: string };

export function appDocumentSource(path: string, gatewayUrl: string): AppDocumentSource {
  const slug = extractSlug(path);
  if (slug) {
    const url = `${gatewayUrl}/apps/${slug}/`;
    return { kind: "runtime", url, baseHref: url };
  }
  if (!/\.html$/i.test(path)) return { kind: "file", src: `/files/${path}` };
  const segments = path.split("/").filter(Boolean).map(encodeURIComponent);
  const folder = segments.slice(0, -1).join("/");
  return { kind: "page", url: `${gatewayUrl}/files/${segments.join("/")}`, baseHref: `${gatewayUrl}/files/${folder ? `${folder}/` : ""}` };
}

/** Whether the shell may run this answer in its app frame: an app's page, or a file page the gateway marks as the owner's own. */
export function isRunnableAppDocument(source: AppDocumentSource, response: Response): boolean {
  return response.ok && (source.kind === "runtime" || (source.kind === "page" && response.headers.get(OWNER_PAGE_HEADER) === "1"));
}

export function injectBridgeIntoAppHtml(
  html: string,
  appName: string,
  themeVars: ThemeVars,
  baseHref: string,
  design?: string,
  participant?: CollaborationParticipant | null,
  /**
   * How the document's linked scripts and stylesheets load from the sandboxed (null-origin) frame.
   * - `credentialed` (runtime apps): marked crossorigin="use-credentials", so the app-session
   *   cookie goes with them; /apps/<slug>/ answers those CORS requests.
   * - `plain` (a legacy page read from /files/): left as the page wrote them. /files/ gives no
   *   credentialed CORS answer, so a marked script or stylesheet would be dropped by the browser;
   *   an ordinary classic script or stylesheet load needs none.
   */
  assets: "credentialed" | "plain" = "credentialed",
): string {
  const bridgeScript = buildBridgeScript(appName, themeVars, design, participant)
    + `\n;if(window.MatrixOS&&window.MatrixOS.db){useDb=true;}if(typeof loadData==="function"){loadData();}\n`;
  const escapedBaseHref = baseHref.replace(/"/g, "&quot;");
  const injection = [
    `<base href="${escapedBaseHref}">`,
    `<meta http-equiv="Content-Security-Policy" content="${APP_IFRAME_CSP.replace(/"/g, "&quot;")}">`,
    `<script>${bridgeScript}</script>`,
  ].join("");

  const rewritten = assets === "credentialed" ? withCredentialedAssets(html) : html;

  if (/<head[^>]*>/i.test(rewritten)) {
    return rewritten.replace(/<head([^>]*)>/i, `<head$1>${injection}`);
  }
  return `<!doctype html><html><head>${injection}</head><body>${rewritten}</body></html>`;
}
