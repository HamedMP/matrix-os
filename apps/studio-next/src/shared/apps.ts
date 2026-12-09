/** Gateway apps in a `<webview>`: one origin per app and computer (see main/apps/host.ts). */
export const APPS_SCHEME = "studio-app";
export const APPS_PARTITION = "persist:studio-apps";
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const COMPUTER = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface AppTarget { slug: string; computer: string }

/** `docs.primary` -> { slug: "docs", computer: "primary" }; anything else is null. */
export function appTargetFromHost(host: string): AppTarget | null {
  const dot = host.indexOf(".");
  if (dot < 1) return null;
  const slug = host.slice(0, dot);
  const computer = host.slice(dot + 1);
  return SLUG.test(slug) && COMPUTER.test(computer) ? { slug, computer } : null;
}

/** The webview URL for an app on a computer, with optional query (`path`, `template`, ...). */
export function appUrl(slug: string, computer: string, query: Record<string, string> = {}): string | null {
  if (!SLUG.test(slug) || !COMPUTER.test(computer)) return null;
  const url = new URL(`${APPS_SCHEME}://${slug}.${computer}/apps/${slug}/`);
  for (const [key, value] of Object.entries(query)) {
    if (/^[a-z][a-z0-9_-]{0,31}$/i.test(key) && typeof value === "string" && value.length <= 2048) url.searchParams.set(key, value);
  }
  return url.toString();
}

export function isAppUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed !== null && parsed.protocol === `${APPS_SCHEME}:` && appTargetFromHost(parsed.host) !== null;
}
