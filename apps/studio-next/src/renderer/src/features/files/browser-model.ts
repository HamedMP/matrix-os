/** Pure Browser helpers: what the address bar means, how a URL shows, how a page may be framed. */

const SEARCH = "https://duckduckgo.com/?q=";
const HOST_LIKE = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\]|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d{1,5})?(?:[/?#].*)?$/i;

/**
 * Address bar text to a URL: full http(s) URLs pass, `localhost:5173/x` and bare hosts get a
 * scheme (http for local, https otherwise), anything else becomes a search. Other schemes
 * (javascript:, file:, data:) are refused.
 */
export function normalizeAddress(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return URL.parse(text)?.href ?? null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^(?:localhost|[\w.-]+):\d/i.test(text)) return null;
  if (!/\s/.test(text) && HOST_LIKE.test(text)) {
    const local = /^(?:localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(text);
    return URL.parse(`${local ? "http" : "https"}://${text}`)?.href ?? null;
  }
  return `${SEARCH}${encodeURIComponent(text)}`;
}

/** How the URL bar shows a URL (Figma 37.1: `localhost:5173/recipes`): no scheme, no trailing slash. */
export function displayUrl(url: string): string {
  if (!url) return "";
  if (url.startsWith("blob:")) return "Local file";
  const parsed = URL.parse(url);
  if (!parsed) return url;
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  return `${parsed.host}${path}${parsed.search}`;
}

/** A short tab title from the URL until the page names itself. */
export function titleForUrl(url: string): string {
  if (!url) return "New tab";
  if (url.startsWith("blob:")) return "File";
  const parsed = URL.parse(url);
  if (!parsed) return "New tab";
  const last = parsed.pathname.split("/").filter(Boolean).pop();
  const word = last ?? parsed.hostname.replace(/^www\./, "").split(".")[0] ?? parsed.host;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function isSecure(url: string): boolean {
  return url.startsWith("https:") || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/.test(url) || url.startsWith("blob:");
}

/**
 * The iframe sandbox for a page. Pages on Studio's own origin never get `allow-same-origin`
 * (with scripts it would lift the sandbox); blob: files from Files open unsandboxed so the PDF
 * viewer can run; other sites keep their own origin so logins work.
 */
export function sandboxFor(url: string, ownOrigin: string): string | undefined {
  if (url.startsWith("blob:")) return undefined;
  const parsed = URL.parse(url);
  if (!parsed) return "";
  if (parsed.origin === ownOrigin) return "allow-scripts allow-forms";
  return "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads";
}
