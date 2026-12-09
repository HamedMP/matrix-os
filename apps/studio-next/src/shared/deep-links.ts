import type { StudioDeepLink } from "./host";

/** Both schemes are registered; `matrix-os://device-auth` is the legacy desktop callback (no query allowed). */
export const DEEP_LINK_SCHEMES = ["matrixos", "matrix-os"] as const;
const MAX_LINK = 2_048;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SAFE_SLOT = /^[a-z0-9][a-z0-9-]{0,62}$/;
const OPEN_TARGETS = new Set(["chat", "terminal", "project", "app", "computer"]);

/**
 * Parses a `matrixos://` link into a bounded, typed action, or null. Nothing in a link is
 * trusted: ids are short safe tokens, and an auth link is only a focus signal.
 */
export function parseDeepLink(raw: unknown): StudioDeepLink | null {
  if (typeof raw !== "string" || raw.length > MAX_LINK) return null;
  const url = URL.parse(raw);
  if (!url) return null;
  const scheme = url.protocol.replace(/:$/, "");
  if (scheme === "matrix-os") {
    // Legacy desktop callback: exactly matrix-os://device-auth, no params.
    return url.host === "device-auth" && (url.pathname === "" || url.pathname === "/") && !url.search && !url.hash
      ? { kind: "auth", status: "unknown" } : null;
  }
  if (scheme !== "matrixos") return null;
  if (url.host === "auth") {
    const status = url.searchParams.get("status");
    return { kind: "auth", status: status === "approved" || status === "denied" ? status : "unknown" };
  }
  if (url.host === "open") {
    const [target, id, ...rest] = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    if (!target || !id || rest.length > 0 || !OPEN_TARGETS.has(target) || !SAFE_ID.test(id)) return null;
    const computer = url.searchParams.get("computer");
    if (computer !== null && !SAFE_SLOT.test(computer)) return null;
    return { kind: "open", target: target as Extract<StudioDeepLink, { kind: "open" }>["target"], id, ...(computer ? { computer } : {}) };
  }
  return null;
}

/** The first deep link among process arguments (Windows/Linux second-instance and cold start). */
export function deepLinkFromArgv(argv: readonly string[]): string | null {
  return argv.find((value) => DEEP_LINK_SCHEMES.some((scheme) => value.startsWith(`${scheme}://`))) ?? null;
}
