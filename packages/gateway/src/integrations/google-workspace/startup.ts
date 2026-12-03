import type { NativeMobileTarget } from "@matrix-os/contracts";
import type { PlatformDb } from "../../platform-db.js";
import { parseCustomMcpEncryptionKey } from "../custom-mcp/crypto.js";
import { createGoogleCalendarAction, GOOGLE_CALENDAR_SCOPES } from "./calendar.js";
import { createGoogleContactsAction, GOOGLE_CONTACTS_SCOPE } from "./contacts.js";
import { createGoogleDocsAction, GOOGLE_DOCS_SCOPE } from "./docs.js";
import { createGoogleDriveAction, GOOGLE_DRIVE_SCOPE } from "./drive.js";
import { createGoogleWorkspaceOAuth } from "./oauth.js";
import { createGoogleWorkspaceRuntime } from "./runtime.js";
import { createGoogleSlidesAction, GOOGLE_SLIDES_SCOPE } from "./slides.js";
import { createGoogleSheetsAction, GOOGLE_SHEETS_SCOPE } from "./sheets.js";
import type { WorkspaceOAuthService } from "./types.js";
import { createLinearOAuth } from "../linear/oauth.js";
import { createLinearAction } from "../linear/transport.js";
import { createSlackConnectOAuth } from "../slack-connect-apps/oauth.js";
import { createSlackConnectAction } from "../slack-connect-apps/transport.js";
import { createAirtableOAuth } from "../airtable/oauth.js";
import { createAirtableAction } from "../airtable/transport.js";
import { createClickUpConnectOAuth } from "../clickup-connect-apps/oauth.js";
import { createClickUpConnectAction } from "../clickup-connect-apps/transport.js";
import { createTodoistConnectOAuth } from "../todoist-connect-apps/oauth.js";
import { createTodoistConnectAction } from "../todoist-connect-apps/transport.js";
import { createHubSpotConnectOAuth } from "../hubspot-connect-apps/oauth.js";
import { createHubSpotConnectAction } from "../hubspot-connect-apps/transport.js";
import { createStripeConnectOAuth, type StripeConnectOAuthConfig } from "../stripe-connect-apps/oauth.js";
import { createStripeConnectAction } from "../stripe-connect-apps/transport.js";
import { createXeroConnectOAuth } from "../xero-connect-apps/oauth.js";
import { createXeroConnectAction } from "../xero-connect-apps/transport.js";
import { createQuickBooksConnectOAuth } from "../quickbooks-connect-apps/oauth.js";
import { checkQuickBooksCompany, createQuickBooksConnectAction } from "../quickbooks-connect-apps/transport.js";
import type { QuickBooksEnvironment } from "../quickbooks-connect-apps/identity.js";
import { createZoomConnectOAuth } from "../zoom-connect-apps/oauth.js";
import { createZoomConnectAction } from "../zoom-connect-apps/transport.js";
import { createZoomDeauthorizationRoutes } from "../zoom-connect-apps/deauthorization.js";
import { createXConnectOAuth } from "../x-connect-apps/oauth.js";
import { createXConnectAction } from "../x-connect-apps/transport.js";
import { createAsanaConnectOAuth } from "../asana-connect-apps/oauth.js";
import { createAsanaConnectAction } from "../asana-connect-apps/transport.js";
import { createDiscordConnectOAuth } from "../discord-connect-apps/oauth.js";
import { createDiscordConnectAction } from "../discord-connect-apps/transport.js";
import { createGitHubConnectOAuth } from "../github-connect-apps/oauth.js";
import { createGitHubConnectAction } from "../github-connect-apps/transport.js";
import { createNotionOAuth } from "../notion/oauth.js";
import { createNotionAction } from "../notion/transport.js";
import { createIntercomConnectOAuth } from "../intercom-connect-apps/oauth.js";
import { createIntercomConnectAction } from "../intercom-connect-apps/transport.js";
import { createJiraConnectOAuth } from "../jira-connect-apps/oauth.js";
import { createJiraConnectAction } from "../jira-connect-apps/transport.js";
import { createDropboxConnectOAuth } from "../dropbox-connect-apps/oauth.js";
import { createDropboxConnectAction } from "../dropbox-connect-apps/transport.js";
import { createZendeskConnectOAuth } from "../zendesk-connect-apps/oauth.js";
import { zendeskConnectAction } from "../zendesk-connect-apps/transport.js";

import { createBoxConnectOAuth } from "../box-connect-apps/oauth.js";
import { createBoxConnectAction } from "../box-connect-apps/transport.js";

interface ProviderConfig { clientId: string; clientSecret: string; redirectUri: string; encryptionKey: string }

interface GoogleProviderConfig {
  clientId?: string;
  clientSecret?: string;
  calendarClientId?: string;
  calendarClientSecret?: string;
  docsClientId?: string;
  docsClientSecret?: string;
  sheetsClientId?: string;
  sheetsClientSecret?: string;
  slidesClientId?: string;
  slidesClientSecret?: string;
  contactsClientId?: string;
  contactsClientSecret?: string;
  redirectUri: string;
  encryptionKey: string;
}

export async function createConfiguredGoogleWorkspace(options: {
  db: PlatformDb; googleDrive?: GoogleProviderConfig; linear?: ProviderConfig; slack?: ProviderConfig;
  discord?: ProviderConfig & { botToken: string };
  github?: ProviderConfig;
  notion?: ProviderConfig;
  jira?: ProviderConfig;
  dropbox?: ProviderConfig;
  box?: ProviderConfig;
  zendesk?: ProviderConfig;
  asana?: ProviderConfig;
  intercom?: ProviderConfig;
  airtable?: ProviderConfig;
  twitter?: ProviderConfig;
  zoom?: ProviderConfig & { webhookSecret: string };
  quickbooks?: ProviderConfig & { environment: QuickBooksEnvironment };
  xero?: ProviderConfig;
  stripe?: StripeConnectOAuthConfig & { encryptionKey: string };
  hubspot?: ProviderConfig;
  todoist?: ProviderConfig;
  clickup?: ProviderConfig;
  nativeMobileTarget?: NativeMobileTarget; maintenance?: boolean;
  isEnabled(owner: string, service: WorkspaceOAuthService): Promise<boolean>;
  isLegacyRetired?(owner: string, service: WorkspaceOAuthService): Promise<boolean>;
  admit<T>(owner: string, work: () => Promise<T>): Promise<T>;
}) {
  const { db, googleDrive, linear, slack, discord, github, notion, jira, dropbox, box, zendesk, asana, intercom, airtable, clickup, todoist, hubspot, stripe, xero, quickbooks, zoom, twitter, isEnabled, isLegacyRetired, admit } = options;
  const store = db.googleWorkspaceStore;
  const first = googleDrive ?? linear ?? slack ?? discord ?? github ?? notion ?? jira ?? dropbox ?? box ?? zendesk ?? asana ?? intercom ?? airtable ?? clickup ?? todoist ?? hubspot ?? stripe ?? xero ?? quickbooks ?? zoom ?? twitter;
  if (!store || !first) throw new Error("Workspace integration storage unavailable");
  const browserOrigin = new URL(first.redirectUri).origin;
  if ([linear, slack, discord, github, notion, jira, dropbox, box, zendesk, asana, intercom, airtable, clickup, todoist, hubspot, stripe, xero, quickbooks, zoom, twitter].some(config => config && new URL(config.redirectUri).origin !== browserOrigin)) throw new Error("Integration origin mismatch");
  const runtime = createGoogleWorkspaceRuntime({ store,
    encryptionKey: googleDrive && parseCustomMcpEncryptionKey(googleDrive.encryptionKey),
    linearEncryptionKey: linear && parseCustomMcpEncryptionKey(linear.encryptionKey),
    slackEncryptionKey: slack && parseCustomMcpEncryptionKey(slack.encryptionKey),
    discordEncryptionKey: discord && parseCustomMcpEncryptionKey(discord.encryptionKey),
    githubEncryptionKey: github && parseCustomMcpEncryptionKey(github.encryptionKey),
    notionEncryptionKey: notion && parseCustomMcpEncryptionKey(notion.encryptionKey),
    jiraEncryptionKey: jira && parseCustomMcpEncryptionKey(jira.encryptionKey),
    dropboxEncryptionKey: dropbox && parseCustomMcpEncryptionKey(dropbox.encryptionKey),
    boxEncryptionKey: box && parseCustomMcpEncryptionKey(box.encryptionKey),
    intercomEncryptionKey: intercom && parseCustomMcpEncryptionKey(intercom.encryptionKey),
    airtableEncryptionKey: airtable && parseCustomMcpEncryptionKey(airtable.encryptionKey),
    xEncryptionKey: twitter && parseCustomMcpEncryptionKey(twitter.encryptionKey),
    zoomEncryptionKey: zoom && parseCustomMcpEncryptionKey(zoom.encryptionKey),
    zoomDeauthorizationRoutes: zoom && createZoomDeauthorizationRoutes({ clientId: zoom.clientId,
      webhookSecret: zoom.webhookSecret, revoke: store.deauthorizeZoom }),
    quickbooksEncryptionKey: quickbooks && parseCustomMcpEncryptionKey(quickbooks.encryptionKey),
    xeroEncryptionKey: xero && parseCustomMcpEncryptionKey(xero.encryptionKey),
    stripeEncryptionKey: stripe && parseCustomMcpEncryptionKey(stripe.encryptionKey),
    hubspotEncryptionKey: hubspot && parseCustomMcpEncryptionKey(hubspot.encryptionKey),
    todoistEncryptionKey: todoist && parseCustomMcpEncryptionKey(todoist.encryptionKey),
    clickupEncryptionKey: clickup && parseCustomMcpEncryptionKey(clickup.encryptionKey),
    zendeskEncryptionKey: zendesk && parseCustomMcpEncryptionKey(zendesk.encryptionKey),
    asanaEncryptionKey: asana && parseCustomMcpEncryptionKey(asana.encryptionKey),
    browserOrigin, nativeMobileTarget: options.nativeMobileTarget, isEnabled, isLegacyRetired, admit,
    providers: {
      google_drive: googleDrive?.clientId && googleDrive.clientSecret ? {
        oauth: createGoogleWorkspaceOAuth({
          clientId: googleDrive.clientId,
          clientSecret: googleDrive.clientSecret,
          redirectUri: googleDrive.redirectUri,
          scopes: [GOOGLE_DRIVE_SCOPE],
        }),
        action: createGoogleDriveAction(),
      } : undefined,
      google_calendar: googleDrive?.calendarClientId && googleDrive.calendarClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({
          clientId: googleDrive.calendarClientId,
          clientSecret: googleDrive.calendarClientSecret,
          redirectUri: googleDrive.redirectUri,
          scopes: GOOGLE_CALENDAR_SCOPES,
        }),
        action: createGoogleCalendarAction(),
      } : undefined,
      google_docs: googleDrive?.docsClientId && googleDrive.docsClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: googleDrive.docsClientId, clientSecret: googleDrive.docsClientSecret,
          redirectUri: googleDrive.redirectUri, scopes: [GOOGLE_DOCS_SCOPE] }),
        action: createGoogleDocsAction(),
      } : undefined,
      google_contacts: googleDrive?.contactsClientId && googleDrive.contactsClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: googleDrive.contactsClientId, clientSecret: googleDrive.contactsClientSecret,
          redirectUri: googleDrive.redirectUri, scopes: [GOOGLE_CONTACTS_SCOPE] }),
        action: createGoogleContactsAction(),
      } : undefined,
      google_slides: googleDrive?.slidesClientId && googleDrive.slidesClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: googleDrive.slidesClientId, clientSecret: googleDrive.slidesClientSecret,
          redirectUri: googleDrive.redirectUri, scopes: [GOOGLE_SLIDES_SCOPE] }),
        action: createGoogleSlidesAction(),
      } : undefined,
      google_sheets: googleDrive?.sheetsClientId && googleDrive.sheetsClientSecret ? {
        oauth: createGoogleWorkspaceOAuth({ clientId: googleDrive.sheetsClientId, clientSecret: googleDrive.sheetsClientSecret,
          redirectUri: googleDrive.redirectUri, scopes: [GOOGLE_SHEETS_SCOPE] }),
        action: createGoogleSheetsAction(),
      } : undefined,
      ...(linear ? { linear: { oauth: createLinearOAuth(linear), action: createLinearAction() } } : {}),
      ...(slack ? { slack: { oauth: createSlackConnectOAuth(slack), action: createSlackConnectAction() } } : {}),
      ...(discord ? { discord: { oauth: createDiscordConnectOAuth(discord),
        action: createDiscordConnectAction(discord) } } : {}),
      ...(github ? { github: { oauth: createGitHubConnectOAuth(github), action: createGitHubConnectAction() } } : {}),
      ...(notion ? { notion: { oauth: createNotionOAuth(notion), action: createNotionAction() } } : {}),
      ...(jira ? { jira: { oauth: createJiraConnectOAuth(jira), action: createJiraConnectAction() } } : {}),
      ...(dropbox ? { dropbox: { oauth: createDropboxConnectOAuth(dropbox), action: createDropboxConnectAction() } } : {}),
      ...(box ? { box: { oauth: createBoxConnectOAuth(box), action: createBoxConnectAction() } } : {}),
      ...(asana ? { asana: { oauth: createAsanaConnectOAuth(asana), action: createAsanaConnectAction() } } : {}),
      ...(clickup ? { clickup: { oauth: createClickUpConnectOAuth(clickup), action: createClickUpConnectAction() } } : {}),
      ...(todoist ? { todoist: { oauth: createTodoistConnectOAuth(todoist), action: createTodoistConnectAction() } } : {}),
      ...(hubspot ? { hubspot: { oauth: createHubSpotConnectOAuth(hubspot), action: createHubSpotConnectAction(hubspot) } } : {}),
      ...(stripe ? { stripe: { oauth: createStripeConnectOAuth(stripe),
        action: createStripeConnectAction({ clientId: stripe.clientId, live: stripe.developerKey.startsWith("rk_live_") }) } } : {}),
      ...(xero ? { xero_accounting_api: { oauth: createXeroConnectOAuth(xero), action: createXeroConnectAction() } } : {}),
      ...(quickbooks ? { quickbooks: { oauth: createQuickBooksConnectOAuth(quickbooks), action: createQuickBooksConnectAction(quickbooks),
        checkAction: (credential, input) => { checkQuickBooksCompany(quickbooks, credential, input); } } } : {}),
      ...(zoom ? { zoom: { oauth: createZoomConnectOAuth(zoom), action: createZoomConnectAction() } } : {}),
      ...(twitter ? { twitter: { oauth: createXConnectOAuth(twitter), action: createXConnectAction() } } : {}),
      ...(airtable ? { airtable: { oauth: createAirtableOAuth(airtable), action: createAirtableAction() } } : {}),
      ...(intercom ? { intercom: { oauth: createIntercomConnectOAuth(intercom), action: createIntercomConnectAction() } } : {}),
      ...(zendesk ? { zendesk: { oauth: createZendeskConnectOAuth(zendesk), action: zendeskConnectAction } } : {}),
    },
  });
  await store.migrate();
  if (linear) await runtime.indexEarlierLinearGrants();
  let pending: Promise<void> | undefined;
  const timer = options.maintenance ? setInterval(() => {
    if (pending) return;
    const now = new Date();
    pending = store.sweepConsent(now).then(async () => {
      if (zoom) await store.sweepZoomDeauthorizations(now);
    }).catch((error: unknown) => {
      console.warn("[google-workspace] Consent maintenance failed", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => { pending = undefined; });
  }, 60_000).unref() : undefined;
  return { runtime, async close() { if (timer) clearInterval(timer); await pending; } };
}
