import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { AppOsScope } from "@matrix-os/contracts/app-os";

export interface AppOsAuditEvent {
  action: "granted" | "revoked" | "ended";
  app: string;
  scopes: readonly AppOsScope[];
  /** The owner who decided, or what ended the app. */
  source: string;
}

/**
 * Appends committed approval changes to `system/activity.log`, where the
 * gateway records its other security events. Never rejects: the change has
 * happened. The log is never synced between computers.
 */
export async function auditApprovals(homePath: string, events: readonly AppOsAuditEvent[]): Promise<void> {
  if (events.length === 0) return;
  const time = new Date().toISOString();
  const lines = events.map(({ action, app, scopes, source }) =>
    // App identities and scopes have no spaces or line breaks. A source may come from a session.
    `[${time}] [security] App approval ${action}: app=${app} scope=${scopes.join(",")} source=${source.replace(/[^\w:.-]/g, "_").slice(0, 160)}\n`);
  try { await appendFile(join(homePath, "system/activity.log"), lines.join("")); }
  catch (error: unknown) {
    console.warn("[app-os] approval change not in the activity log", error instanceof Error ? error.name : "UnknownError");
  }
}
