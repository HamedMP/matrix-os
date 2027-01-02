import type { NativeMobileTarget } from "@matrix-os/contracts";
import type { PlatformDb } from "../../platform-db.js";
import { parseCustomMcpEncryptionKey } from "../custom-mcp/crypto.js";
import { createGoogleCalendarAction, GOOGLE_CALENDAR_SCOPES } from "./calendar.js";
import { createGoogleContactsAction, GOOGLE_CONTACTS_SCOPE } from "./contacts.js";
import { createGoogleDocsAction, GOOGLE_DOCS_SCOPE } from "./docs.js";
import { createGoogleDriveAction, GOOGLE_DRIVE_SCOPE } from "./drive.js";
import { createGoogleWorkspaceOAuth } from "./oauth.js";
import { createGoogleWorkspaceRuntime } from "./runtime.js";
import { createGoogleSheetsAction, GOOGLE_SHEETS_SCOPE } from "./sheets.js";
import { createGoogleSlidesAction, GOOGLE_SLIDES_SCOPE } from "./slides.js";
import type { GoogleWorkspaceService } from "./types.js";

export async function createConfiguredGoogleWorkspace(options: {
  db: PlatformDb; clientId?: string; clientSecret?: string; calendarClientId?: string; calendarClientSecret?: string;
  docsClientId?: string; docsClientSecret?: string; sheetsClientId?: string; sheetsClientSecret?: string;
  contactsClientId?: string; contactsClientSecret?: string; slidesClientId?: string; slidesClientSecret?: string;
  redirectUri: string; encryptionKey: string;
  nativeMobileTarget?: NativeMobileTarget; maintenance?: boolean;
  isEnabled(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
  isLegacyRetired?(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
  admit<T>(owner: string, work: () => Promise<T>): Promise<T>;
}) {
  const { db, redirectUri, isEnabled, isLegacyRetired, admit, clientId, clientSecret, calendarClientId, calendarClientSecret,
    docsClientId, docsClientSecret, sheetsClientId, sheetsClientSecret, contactsClientId, contactsClientSecret, slidesClientId, slidesClientSecret } = options;
  const store = db.googleWorkspaceStore;
  if (!store) throw new Error("Workspace integration storage unavailable");
  const runtime = createGoogleWorkspaceRuntime({ store, encryptionKey: parseCustomMcpEncryptionKey(options.encryptionKey),
    browserOrigin: new URL(redirectUri).origin, nativeMobileTarget: options.nativeMobileTarget, isEnabled, isLegacyRetired, admit,
    providers: {
      google_drive: clientId && clientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId, clientSecret, redirectUri, scopes: [GOOGLE_DRIVE_SCOPE] }),
        action: createGoogleDriveAction(),
      } : undefined,
      google_calendar: calendarClientId && calendarClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: calendarClientId, clientSecret: calendarClientSecret,
          redirectUri, scopes: GOOGLE_CALENDAR_SCOPES }),
        action: createGoogleCalendarAction(),
      } : undefined,
      google_docs: docsClientId && docsClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: docsClientId, clientSecret: docsClientSecret,
          redirectUri, scopes: [GOOGLE_DOCS_SCOPE] }),
        action: createGoogleDocsAction(),
      } : undefined,
      google_contacts: contactsClientId && contactsClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: contactsClientId, clientSecret: contactsClientSecret,
          redirectUri, scopes: [GOOGLE_CONTACTS_SCOPE] }),
        action: createGoogleContactsAction(),
      } : undefined,
      google_sheets: sheetsClientId && sheetsClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: sheetsClientId, clientSecret: sheetsClientSecret,
          redirectUri, scopes: [GOOGLE_SHEETS_SCOPE] }),
        action: createGoogleSheetsAction(),
      } : undefined,
      google_slides: slidesClientId && slidesClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: slidesClientId, clientSecret: slidesClientSecret,
          redirectUri, scopes: [GOOGLE_SLIDES_SCOPE] }),
        action: createGoogleSlidesAction(),
      } : undefined,
    },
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
