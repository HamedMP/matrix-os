// Types and tolerant parsers for the gateway integration proxy routes
// (/api/integrations* — packages/gateway/src/integrations/routes.ts, either
// served directly by the gateway or proxied to the platform). Renderers
// only ever handle display-safe fields: no tokens, no scopes beyond counts,
// no provider error text. Logo URLs are accepted only from the HTTPS catalog
// response and remain display-only.
import type { GmailConnectionMethod } from "./integration-marketplace.js";

export const MAX_AVAILABLE_INTEGRATIONS = 200;
export const MAX_CONNECTED_INTEGRATIONS = 200;
export const INTEGRATION_RECONNECT_REQUIRED = "reconnect_required";
export const GMAIL_LOGO_URL = "https://www.gstatic.com/images/branding/product/2x/gmail_96dp.png";
export const INTEGRATION_VENDOR_LOGOS: Readonly<Record<string, string>> = {
  clickup: "https://clickup.com/favicons/apple-touch-icon.png",
  todoist: "https://www.todoist.com/static/favicon-32x32.png",
  hubspot: "https://www.hubspot.com/hubfs/HubSpot_Logos/HubSpot-Inversed-Favicon.png",
  stripe: "https://stripe.com/favicon.ico",
  xero_accounting_api: "https://www.xero.com/content/dam/xero/pilot-images/admin/icons/favicon/apple-touch-icon.png",
  quickbooks: "https://quickbooks.intuit.com/cas/dam/IMAGE/A7mjJ5rpg/apple-touch-icon-196x196.png",
  zoom: "https://www.zoom.com/favicon.ico",
  airtable: "https://static.airtable.com/images/favicon/favicon-32x32.png",
  asana: "https://asana.com/favicon.ico",
  box: "https://developer.box.com/mintlify-assets/_mintlify/favicons/box/ZCmC4_xrCUAVE-ZZ/_generated/favicon/apple-touch-icon.png",
  discord: "https://discord.com/assets/favicon.ico",
  dropbox: "https://cfl.dropboxstatic.com/static/images/favicon.ico",
  github: "https://github.githubassets.com/favicons/favicon.png",
  gmail: GMAIL_LOGO_URL,
  google_contacts: "https://www.gstatic.com/images/branding/product/2x/contacts_2022_48dp.png",
  google_calendar: "https://www.gstatic.com/images/branding/product/2x/calendar_2020q4_48dp.png",
  google_docs: "https://www.gstatic.com/images/branding/product/2x/docs_2020q4_48dp.png",
  google_drive: "https://www.gstatic.com/images/branding/product/2x/drive_2020q4_48dp.png",
  google_sheets: "https://www.gstatic.com/images/branding/product/2x/sheets_2020q4_48dp.png",
  google_slides: "https://www.gstatic.com/images/branding/product/2x/slides_2020q4_48dp.png",
  intercom: "https://www.intercom.com/intercom-marketing-site/favicons/favicon-32x32.png",
  jira: "https://dac-static.atlassian.com/_static/JiraV2.svg",
  linear: "https://linear.app/static/apple-touch-icon.png?v=2",
  notion: "https://www.notion.com/front-static/favicon.ico",
  slack: "https://a.slack-edge.com/9cc0056/img/icons/favicon-32.png",
  zendesk: "https://developer.zendesk.com/icons/icon-96x96.png",
};

export interface AvailableIntegration {
  id: string;
  name: string;
  category: string;
  description?: string;
  authType?: "oauth" | "keys";
  logoUrl?: string;
}

export interface ConnectedIntegration {
  id: string;
  service: string;
  accountLabel: string;
  accountEmail: string | null;
  status: string;
  connectedAt: string;
  refreshPending?: boolean;
  connectionMethod?: GmailConnectionMethod;
}

/** Missing or future transport metadata remains unknown on older client/server pairs. */
export function parseIntegrationConnectionMethod(service: string, value: unknown): GmailConnectionMethod | undefined {
  return service === "gmail" && (value === "matrix" || value === "pipedream") ? value : undefined;
}

export function integrationConnectionMethodLabel(service: string, value: unknown): string | undefined {
  if (service !== "gmail") return undefined;
  const method = parseIntegrationConnectionMethod(service, value);
  return method === "matrix" ? "Matrix" : method === "pipedream" ? "Pipedream" : "Method unavailable";
}

export function integrationConnectionStatusLabel(status: string): string {
  return status === INTEGRATION_RECONNECT_REQUIRED ? "Reconnect required" : status;
}

// Service ids are registry slugs (e.g. "gmail", "google_calendar"). Validated
// before the id is embedded in a request body or compared locally.
const SERVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// Connection ids are platform UUIDs; the gateway enforces the same shape
// (UUID_RE in integrations/routes.ts) before touching the DB.
const CONNECTION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GOOGLE_WORKSPACE_AUTHORIZE_PATH = "/api/integrations/google-workspace/oauth/authorize";
export const GOOGLE_WORKSPACE_CALLBACK_PATH = "/api/integrations/google-workspace/oauth/callback";
export const LINEAR_AUTHORIZE_PATH = "/api/integrations/linear/oauth/authorize";
export const LINEAR_CALLBACK_PATH = "/api/integrations/linear/oauth/callback";
export const SLACK_CONNECT_AUTHORIZE_PATH = "/api/integrations/slack/oauth/authorize";
export const SLACK_CONNECT_CALLBACK_PATH = "/api/integrations/slack/oauth/callback";
export const NOTION_AUTHORIZE_PATH = "/api/integrations/notion/oauth/authorize";
export const NOTION_CALLBACK_PATH = "/api/integrations/notion/oauth/callback";
export const GITHUB_CONNECT_AUTHORIZE_PATH = "/api/integrations/github/oauth/authorize";
export const GITHUB_CONNECT_CALLBACK_PATH = "/api/integrations/github/oauth/callback";
export const DISCORD_CONNECT_AUTHORIZE_PATH = "/api/integrations/discord/oauth/authorize";
export const DISCORD_CONNECT_CALLBACK_PATH = "/api/integrations/discord/oauth/callback";
export const ASANA_CONNECT_AUTHORIZE_PATH = "/api/integrations/asana/oauth/authorize";
export const ASANA_CONNECT_CALLBACK_PATH = "/api/integrations/asana/oauth/callback";
export const JIRA_CONNECT_AUTHORIZE_PATH = "/api/integrations/jira/oauth/authorize";
export const JIRA_CONNECT_CALLBACK_PATH = "/api/integrations/jira/oauth/callback";
export const DROPBOX_CONNECT_AUTHORIZE_PATH = "/api/integrations/dropbox/oauth/authorize";
export const DROPBOX_CONNECT_CALLBACK_PATH = "/api/integrations/dropbox/oauth/callback";
export const ZENDESK_CONNECT_AUTHORIZE_PATH = "/api/integrations/zendesk/oauth/authorize";
export const ZENDESK_CONNECT_CALLBACK_PATH = "/api/integrations/zendesk/oauth/callback";
export const INTERCOM_CONNECT_AUTHORIZE_PATH = "/api/integrations/intercom/oauth/authorize";
export const INTERCOM_CONNECT_CALLBACK_PATH = "/api/integrations/intercom/oauth/callback";
export const BOX_CONNECT_AUTHORIZE_PATH = "/api/integrations/box/oauth/authorize";
export const BOX_CONNECT_CALLBACK_PATH = "/api/integrations/box/oauth/callback";
export const AIRTABLE_AUTHORIZE_PATH = "/api/integrations/airtable/oauth/authorize";
export const AIRTABLE_CALLBACK_PATH = "/api/integrations/airtable/oauth/callback";
export const CLICKUP_CONNECT_AUTHORIZE_PATH = "/api/integrations/clickup/oauth/authorize";
export const CLICKUP_CONNECT_CALLBACK_PATH = "/api/integrations/clickup/oauth/callback";
export const TODOIST_CONNECT_AUTHORIZE_PATH = "/api/integrations/todoist/oauth/authorize";
export const TODOIST_CONNECT_CALLBACK_PATH = "/api/integrations/todoist/oauth/callback";
export const HUBSPOT_CONNECT_AUTHORIZE_PATH = "/api/integrations/hubspot/oauth/authorize";
export const HUBSPOT_CONNECT_CALLBACK_PATH = "/api/integrations/hubspot/oauth/callback";
export const STRIPE_CONNECT_AUTHORIZE_PATH = "/api/integrations/stripe/oauth/authorize";
export const STRIPE_CONNECT_CALLBACK_PATH = "/api/integrations/stripe/oauth/callback";
export const XERO_CONNECT_AUTHORIZE_PATH = "/api/integrations/xero/oauth/authorize";
export const XERO_CONNECT_CALLBACK_PATH = "/api/integrations/xero/oauth/callback";
export const QUICKBOOKS_CONNECT_AUTHORIZE_PATH = "/api/integrations/quickbooks/oauth/authorize";
export const QUICKBOOKS_CONNECT_CALLBACK_PATH = "/api/integrations/quickbooks/oauth/callback";
export const ZOOM_CONNECT_AUTHORIZE_PATH = "/api/integrations/zoom/oauth/authorize";
export const ZOOM_CONNECT_CALLBACK_PATH = "/api/integrations/zoom/oauth/callback";
export const ZOOM_DEAUTHORIZATION_PATH = "/api/integrations/webhook/zoom/deauthorized";
export const X_CONNECT_AUTHORIZE_PATH = "/api/integrations/twitter/oauth/authorize";
export const X_CONNECT_CALLBACK_PATH = "/api/integrations/twitter/oauth/callback";
export const GOOGLE_WORKSPACE_SERVICES = ["google_drive", "google_calendar", "google_docs", "google_sheets", "google_slides", "google_contacts"] as const;
export type GoogleWorkspaceService = (typeof GOOGLE_WORKSPACE_SERVICES)[number];

// Gateway persistence and platform cleanup must agree on these references.
export const WORKSPACE_ACCOUNT_PREFIXES = {
  "google-workspace": "matrix_google_workspace_",
  linear: "matrix_linear_",
  slack: "matrix_slack_",
  github: "matrix_github_",
  discord: "matrix_discord_",
  jira: "matrix_jira_",
  notion: "matrix_notion_",
  dropbox: "matrix_dropbox_",
  box: "matrix_box_",
  zendesk: "matrix_zendesk_",
  asana: "matrix_asana_",
  intercom: "matrix_intercom_",
  airtable: "matrix_airtable_",
  clickup: "matrix_clickup_",
  todoist: "matrix_todoist_",
  hubspot: "matrix_hubspot_",
  stripe: "matrix_stripe_",
  xero: "matrix_xero_",
  quickbooks: "matrix_quickbooks_",
  zoom: "matrix_zoom_",
  twitter: "matrix_twitter_",
} as const;
const workspacePrefixes = Object.values(WORKSPACE_ACCOUNT_PREFIXES);
export function isWorkspaceAccountId(id: string): boolean {
  return workspacePrefixes.some(prefix => id.startsWith(prefix));
}

export function isGoogleWorkspaceService(service: string): service is GoogleWorkspaceService {
  return GOOGLE_WORKSPACE_SERVICES.some(id => id === service);
}

export const WORKSPACE_OAUTH_SERVICES = [
  ...GOOGLE_WORKSPACE_SERVICES,
  "linear",
  "slack",
  "discord",
  "github",
  "notion",
  "jira",
  "dropbox",
  "box",
  "zendesk",
  "asana",
  "intercom",
  "airtable",
  "clickup",
  "todoist",
  "hubspot",
  "stripe",
  "xero_accounting_api",
  "quickbooks",
  "zoom",
  "twitter",
] as const;
export type WorkspaceOAuthService = (typeof WORKSPACE_OAUTH_SERVICES)[number];

export function isWorkspaceOAuthService(service: string): service is WorkspaceOAuthService {
  return WORKSPACE_OAUTH_SERVICES.some(id => id === service);
}

export const WORKSPACE_OAUTH_FAMILIES = [
  "google-workspace",
  "linear",
  "slack",
  "discord",
  "github",
  "notion",
  "jira",
  "dropbox",
  "box",
  "zendesk",
  "asana",
  "intercom",
  "airtable",
  "clickup",
  "todoist",
  "hubspot",
  "stripe",
  "xero",
  "quickbooks",
  "zoom",
  "twitter",
] as const;
export type WorkspaceOAuthFamily = (typeof WORKSPACE_OAUTH_FAMILIES)[number];

export const workspaceOAuthFamily = (service: WorkspaceOAuthService): WorkspaceOAuthFamily =>
  isGoogleWorkspaceService(service) ? "google-workspace" : service === "xero_accounting_api" ? "xero" : service;
export const workspaceAccountId = (id: string, service: WorkspaceOAuthService) =>
  `${WORKSPACE_ACCOUNT_PREFIXES[workspaceOAuthFamily(service)]}${id}`;

export const GMAIL_AUTHORIZE_PATH = "/auth/gmail";
const directAuthorizationPaths = {
  gmail: GMAIL_AUTHORIZE_PATH,
  linear: LINEAR_AUTHORIZE_PATH,
  slack: SLACK_CONNECT_AUTHORIZE_PATH,
  github: GITHUB_CONNECT_AUTHORIZE_PATH,
  discord: DISCORD_CONNECT_AUTHORIZE_PATH,
  jira: JIRA_CONNECT_AUTHORIZE_PATH,
  notion: NOTION_AUTHORIZE_PATH,
  dropbox: DROPBOX_CONNECT_AUTHORIZE_PATH,
  box: BOX_CONNECT_AUTHORIZE_PATH,
  zendesk: ZENDESK_CONNECT_AUTHORIZE_PATH,
  asana: ASANA_CONNECT_AUTHORIZE_PATH,
  intercom: INTERCOM_CONNECT_AUTHORIZE_PATH,
  airtable: AIRTABLE_AUTHORIZE_PATH,
  clickup: CLICKUP_CONNECT_AUTHORIZE_PATH,
  todoist: TODOIST_CONNECT_AUTHORIZE_PATH,
  hubspot: HUBSPOT_CONNECT_AUTHORIZE_PATH,
  stripe: STRIPE_CONNECT_AUTHORIZE_PATH,
  xero_accounting_api: XERO_CONNECT_AUTHORIZE_PATH,
  quickbooks: QUICKBOOKS_CONNECT_AUTHORIZE_PATH,
  zoom: ZOOM_CONNECT_AUTHORIZE_PATH,
  twitter: X_CONNECT_AUTHORIZE_PATH,
} as const;

export function matrixOAuthAuthorizePath(service: string): string | null {
  if (isGoogleWorkspaceService(service)) return GOOGLE_WORKSPACE_AUTHORIZE_PATH;
  return Object.hasOwn(directAuthorizationPaths, service)
    ? directAuthorizationPaths[service as keyof typeof directAuthorizationPaths] : null;
}

export function isMatrixOAuthAuthorizePath(path: string): boolean {
  return path === GOOGLE_WORKSPACE_AUTHORIZE_PATH || Object.values(directAuthorizationPaths).some(value => value === path);
}

/** Match only the configured Matrix launcher with one canonical opaque state. */
export function isMatrixOAuthAuthorizeUrl(value: string, service: string, platformOrigin: string): boolean {
  const authorizePath = matrixOAuthAuthorizePath(service);
  if (!authorizePath) return false;
  let origin: URL;
  try {
    origin = new URL(platformOrigin);
  } catch (error: unknown) {
    if (error instanceof TypeError) return false;
    throw error;
  }
  const prefix = `${origin.origin}${authorizePath}?state=`;
  return origin.protocol === "https:" && value.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(value.slice(prefix.length));
}

export function isGoogleWorkspaceAuthorizeUrl(value: string, service: string, platformOrigin: string): boolean {
  return isGoogleWorkspaceService(service) && isMatrixOAuthAuthorizeUrl(value, service, platformOrigin);
}

export function isValidServiceId(value: unknown): value is string {
  return typeof value === "string" && SERVICE_ID_RE.test(value);
}

export function isValidConnectionId(value: unknown): value is string {
  return typeof value === "string" && CONNECTION_ID_RE.test(value);
}

export function isExpiredDiscordConnection(account: { service: string; status: string }): boolean {
  return account.service === "discord" && account.status === "expired";
}

export function canRetryDiscordRefresh(account: { id: string; service: string; status: string; refresh_pending?: unknown }): boolean {
  return isExpiredDiscordConnection(account) && account.refresh_pending === true && isValidConnectionId(account.id);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asList(value: unknown, envelopeKeys: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  if (!record) return [];
  for (const key of envelopeKeys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return [];
}

function asTrimmedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

function asHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  return new URL(value).protocol === "https:" ? value : undefined;
}

export function displayIntegrationName(value: string): string {
  if (value === "posthog" || value === "posthog_oauth") return "PostHog";
  return value
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(" ");
}

export function parseAvailableIntegrations(value: unknown): AvailableIntegration[] {
  const list = asList(value, ["services", "available"]);
  const out: AvailableIntegration[] = [];
  for (const raw of list.slice(0, MAX_AVAILABLE_INTEGRATIONS)) {
    const record = asRecord(raw);
    if (!record) continue;
    const id = asTrimmedString(record.id, 64);
    if (!id) continue;
    const name = asTrimmedString(record.name, 100) ?? id;
    const category = asTrimmedString(record.category, 64) ?? "other";
    const description = asTrimmedString(record.description, 180);
    const logoUrl = asHttpsUrl(record.logoUrl)
      ?? asHttpsUrl(record.logo_url)
      ?? asHttpsUrl(INTEGRATION_VENDOR_LOGOS[id]);
    out.push({
      id,
      name,
      category,
      ...(record.authType === "oauth" || record.authType === "keys" ? { authType: record.authType } : {}),
      ...(description ? { description } : {}),
      ...(logoUrl ? { logoUrl } : {}),
    });
  }
  return out;
}

export function parseConnectedIntegrations(value: unknown): ConnectedIntegration[] {
  // GET / returns a bare array; POST /sync returns { synced, services }.
  const list = asList(value, ["connections", "services"]);
  const out: ConnectedIntegration[] = [];
  for (const raw of list.slice(0, MAX_CONNECTED_INTEGRATIONS)) {
    const record = asRecord(raw);
    if (!record) continue;
    const id = asTrimmedString(record.id, 64);
    const service = asTrimmedString(record.service, 64);
    if (!id || !service) continue;
    const accountLabel = asTrimmedString(record.account_label, 100) ?? service;
    const accountEmail = asTrimmedString(record.account_email, 256);
    const status = asTrimmedString(record.status, 32) ?? "active";
    const connectedAt = asTrimmedString(record.connected_at, 64) ?? "";
    const connectionMethod = parseIntegrationConnectionMethod(service, record.connection_method);
    out.push({ id, service, accountLabel, accountEmail, status, connectedAt,
      ...(connectionMethod ? { connectionMethod } : {}),
      ...(canRetryDiscordRefresh({ id, service, status, refresh_pending: record.refresh_pending }) ? { refreshPending: true } : {}),
    });
  }
  return out;
}

// The connect endpoint returns { url, service }. Every renderer opens the URL
// in an external tab or popup, so refuse anything that is not HTTPS here.
export function parseConnectUrl(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  const url = asTrimmedString(record.url, 2048);
  if (!url || !URL.canParse(url)) return null;
  return new URL(url).protocol === "https:" ? url : null;
}

export type IntegrationConnectionSnapshot = Pick<ConnectedIntegration, "id" | "service" | "status" | "connectedAt">;

/** Compare the same account against its pre-consent snapshot; reauthorization keeps its ID. */
export function hasCompletedIntegrationConnection(
  previous: readonly IntegrationConnectionSnapshot[],
  service: string,
  current: readonly IntegrationConnectionSnapshot[],
): boolean {
  return current.some(connection => {
    if (connection.service !== service || connection.status !== "active") return false;
    const before = previous.find(item => item.id === connection.id);
    if (!before) return true;
    if (before.service !== service) return false;
    if (before.status !== "active") return true;
    const priorTime = Date.parse(before.connectedAt);
    const currentTime = Date.parse(connection.connectedAt);
    return Number.isFinite(priorTime) && Number.isFinite(currentTime) && currentTime > priorTime;
  });
}


export interface IntegrationConnectResponse { url: string; attemptId?: string }
export type IntegrationAttemptStatus = { status: "pending" | "failed" | "expired" } | { status: "succeeded"; accountId: string };

/** A malformed supplied receipt must never silently become a legacy response. */
export function parseIntegrationConnectResponse(value: unknown): IntegrationConnectResponse | null {
  const record = asRecord(value);
  const url = parseConnectUrl(value);
  if (!record || !url || ("attemptId" in record && !isValidConnectionId(record.attemptId))) return null;
  return { url, ...(typeof record.attemptId === "string" ? { attemptId: record.attemptId } : {}) };
}

export function parseIntegrationAttemptStatus(value: unknown): IntegrationAttemptStatus | null {
  const record = asRecord(value);
  if (!record) return null;
  if (record.status === "succeeded") return isValidConnectionId(record.accountId) ? { status: "succeeded", accountId: record.accountId } : null;
  return record.status === "pending" || record.status === "failed" || record.status === "expired" ? { status: record.status } : null;
}

export function isCompletedIntegrationAttempt(receipt: IntegrationAttemptStatus, service: string, connections: readonly IntegrationConnectionSnapshot[]): boolean {
  return receipt.status === "succeeded" && connections.some(connection => connection.id === receipt.accountId && connection.service === service && connection.status === "active");
}
