import type { NativeMobileTarget } from "@matrix-os/contracts";
import type { PlatformDb } from "../../platform-db.js";
import { parseCustomMcpEncryptionKey } from "../custom-mcp/crypto.js";
import { createGoogleDriveAction, GOOGLE_DRIVE_SCOPE } from "./drive.js";
import { createGoogleWorkspaceOAuth } from "./oauth.js";
import { createGoogleWorkspaceRuntime } from "./runtime.js";
import type { GoogleWorkspaceService } from "./types.js";

export async function createConfiguredGoogleWorkspace(options: {
  db: PlatformDb; clientId: string; clientSecret: string; redirectUri: string; encryptionKey: string;
  nativeMobileTarget?: NativeMobileTarget; maintenance?: boolean;
  isEnabled(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
  isLegacyRetired?(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
  admit<T>(owner: string, work: () => Promise<T>): Promise<T>;
}) {
  const { db, redirectUri, isEnabled, isLegacyRetired, admit } = options;
  const store = db.googleWorkspaceStore;
  if (!store) throw new Error("Workspace integration storage unavailable");
  const runtime = createGoogleWorkspaceRuntime({ store, encryptionKey: parseCustomMcpEncryptionKey(options.encryptionKey),
    browserOrigin: new URL(redirectUri).origin, nativeMobileTarget: options.nativeMobileTarget, isEnabled, isLegacyRetired, admit,
    providers: { google_drive: { oauth: createGoogleWorkspaceOAuth({ clientId: options.clientId,
      clientSecret: options.clientSecret, redirectUri, scopes: [GOOGLE_DRIVE_SCOPE] }), action: createGoogleDriveAction() } },
  });
  await store.migrate();
  let pending: Promise<void> | undefined;
  const timer = options.maintenance ? setInterval(() => {
    if (pending) return;
    pending = store.sweepConsent(new Date()).catch((error: unknown) => {
      console.warn("[google-workspace] Consent maintenance failed", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => { pending = undefined; });
  }, 60_000).unref() : undefined;
  return { runtime, async close() { if (timer) clearInterval(timer); await pending; } };
}
