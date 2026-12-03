/**
 * Maps structured log fields to a fixed route or feature name for incident
 * summaries. Anything not on these allowlists becomes "unknown", so a summary
 * can never carry an id, path or free text taken from a log line.
 */

/** Gateway `/api/<family>` route families. */
const API_FAMILIES = new Set([
  "agents", "ai", "app-gallery", "apps", "bot-routines", "bridge", "browser", "canvas", "canvases",
  "chat-agents", "chat-mentions", "chat-navigation", "chat-providers", "chat-usage", "chats",
  "coding-agents", "collaboration", "conversations", "cron", "data-imports", "desktop-pairing",
  "file-previews", "files", "github", "hermes", "identity", "integrations", "layout", "messages",
  "notifications", "onboarding", "os-view-state", "plugins", "profile", "projects", "push",
  "sessions", "settings", "share", "shell", "social", "speech", "sync", "system", "tasks",
  "terminal", "theme", "usage", "workspace",
]);

/** Feature names accepted verbatim from `action`/`feature` fields. */
const FEATURES = new Set([
  "chat", "chat-run", "app-build", "app-open", "provider-login", "terminal", "files", "settings",
  "onboarding", "sync", "integrations", "voice", "cron", "heartbeat",
]);

/** Shell client-error `source` values, reported as `shell/<source>`. */
const SHELL_SOURCES = new Set(["error-boundary", "global-error", "unhandled-rejection", "window-error"]);

const SEGMENT = /^[a-z][a-z0-9-]{0,39}$/;

function fromPath(value: string): string | null {
  const match = /^\/api\/([^/?#]+)/.exec(value);
  if (!match) return null;
  const family = match[1]!;
  return SEGMENT.test(family) && API_FAMILIES.has(family) ? `api/${family}` : null;
}

export function extractAction(fields: Record<string, unknown>): string {
  for (const key of ["action", "feature"]) {
    const value = fields[key];
    if (typeof value === "string" && FEATURES.has(value)) return value;
  }
  for (const key of ["route", "path"]) {
    const value = fields[key];
    if (typeof value === "string") {
      const action = fromPath(value);
      if (action) return action;
    }
  }
  const source = fields.source;
  if (typeof source === "string" && SHELL_SOURCES.has(source)) return `shell/${source}`;
  return "unknown";
}
