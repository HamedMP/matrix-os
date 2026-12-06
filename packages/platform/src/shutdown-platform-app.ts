import type { PlatformApp } from "./platform-app-types.js";
/** Drain owned request authority before its shared infrastructure is destroyed. */
export async function shutdownPlatformApp(app: Pick<PlatformApp, "shutdownPostHog" | "shutdownBrowserApprovals" | "shutdownFleetAdmin">,
  qualified?: { close(): Promise<void> } | null) {
  try { await qualified?.close(); }
  finally {
    try { await app.shutdownBrowserApprovals?.(); }
    finally { try { await app.shutdownFleetAdmin?.(); } finally { await app.shutdownPostHog(); } }
  }
}
