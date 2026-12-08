import { resolveStudioV2Mobile } from "@/lib/ws17-flags";

/** Set once the launch has resolved flags; links before that keep their path. */
let cachedStudioV2Mobile = false;

export const LEGACY_SHELL_HREF = "/(drawer)";
export const STUDIO_SHELL_HREF = "/(studio)/(tabs)/studio";

/** Where a signed-in launch lands: Studio v2 when its flags are on, today's tabs otherwise. */
export async function resolveShellHref(): Promise<string> {
  const enabled = await resolveStudioV2Mobile();
  cachedStudioV2Mobile = enabled;
  return enabled ? STUDIO_SHELL_HREF : LEGACY_SHELL_HREF;
}

/** `isCurrent` is checked after flags resolve: a launch that was superseded (or sent to setup) never navigates. */
export async function openShell(router: { replace: (href: never) => void }, isCurrent: () => boolean = () => true): Promise<void> {
  const href = await resolveShellHref();
  if (isCurrent()) router.replace(href as never);
}


/**
 * The route part of a link: native links arrive as full URLs (`matrixos://agents`,
 * `matrixos:///agents`, `https://app.matrix-os.com/agents`); a path stays as it is.
 */
function routeOf(path: string): string {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^#]*)/i.exec(path);
  if (!match) return path;
  const [, scheme = "", host = "", rest = ""] = match;
  // A custom scheme's "host" is the first route segment; a web link's host is the site.
  const route = /^https?$/i.test(scheme) || host === "" ? rest : `/${host}${rest}`;
  return route.startsWith("/") ? route : `/${route}`;
}

/**
 * Old top-level URLs keep resolving under Studio v2 (MB-F2): `/agents` → Inbox,
 * `/terminal` → Studio, `/settings` and `/apps` → More. Deeper paths (a chat,
 * an agent thread) still open their screen. Before flags resolve, nothing moves.
 */
export function legacyRouteRedirect(path: string, studioEnabled: boolean = cachedStudioV2Mobile): string {
  if (!studioEnabled) return path;
  const [pathname = "", query] = routeOf(path).split("?");
  const normalized = pathname.replace(/\/+$/, "") || "/";
  const target = {
    "/agents": "/inbox",
    "/terminal": "/studio",
    "/settings": "/more",
    "/apps": "/more",
  }[normalized];
  if (!target) return path;
  return query ? `${target}?${query}` : target;
}
