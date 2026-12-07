import { isGoogleWorkspaceService, type WorkspaceOAuthService } from "@matrix-os/contracts";
export { GOOGLE_WORKSPACE_SERVICES, WORKSPACE_OAUTH_SERVICES, isGoogleWorkspaceService, isWorkspaceOAuthService,
  type GoogleWorkspaceService, type WorkspaceOAuthService } from "@matrix-os/contracts";

const accountPrefix = "matrix_google_workspace_";

const linearAccountPrefix = "matrix_linear_";
const slackAccountPrefix = "matrix_slack_";
const discordAccountPrefix = "matrix_discord_";
const asanaAccountPrefix = "matrix_asana_";
const jiraAccountPrefix = "matrix_jira_";
const dropboxAccountPrefix = "matrix_dropbox_";
const zendeskAccountPrefix = "matrix_zendesk_";
const intercomAccountPrefix = "matrix_intercom_";
const githubAccountPrefix = "matrix_github_";
const notionAccountPrefix = "matrix_notion_";
const boxAccountPrefix = "matrix_box_";
const airtableAccountPrefix = "matrix_airtable_";
const clickupAccountPrefix = "matrix_clickup_";
const todoistAccountPrefix = "matrix_todoist_";
const hubspotAccountPrefix = "matrix_hubspot_";
const stripeAccountPrefix = "matrix_stripe_";
const xeroAccountPrefix = "matrix_xero_";
const quickbooksAccountPrefix = "matrix_quickbooks_";
const zoomAccountPrefix = "matrix_zoom_";
export const WORKSPACE_OAUTH_FAMILIES = ["google-workspace", "linear", "slack", "discord", "github", "notion", "jira", "dropbox", "box", "zendesk", "asana", "intercom", "airtable", "clickup", "todoist", "hubspot", "stripe", "xero", "quickbooks", "zoom"] as const;
export type WorkspaceOAuthFamily = (typeof WORKSPACE_OAUTH_FAMILIES)[number];

export const googleWorkspaceAccountId = (id: string) => `${accountPrefix}${id}`;
const accountPrefixes: Record<WorkspaceOAuthFamily, string> = {
  "google-workspace": accountPrefix,
  linear: linearAccountPrefix,
  slack: slackAccountPrefix,
  discord: discordAccountPrefix,
  github: githubAccountPrefix,
  notion: notionAccountPrefix,
  jira: jiraAccountPrefix,
  dropbox: dropboxAccountPrefix,
  box: boxAccountPrefix,
  zendesk: zendeskAccountPrefix,
  asana: asanaAccountPrefix,
  intercom: intercomAccountPrefix,
  airtable: airtableAccountPrefix,
  zoom: zoomAccountPrefix,
  quickbooks: quickbooksAccountPrefix,
  xero: xeroAccountPrefix,
  stripe: stripeAccountPrefix,
  hubspot: hubspotAccountPrefix,
  todoist: todoistAccountPrefix,
  clickup: clickupAccountPrefix,
};
export const workspaceOAuthFamily = (service: WorkspaceOAuthService): WorkspaceOAuthFamily =>
  isGoogleWorkspaceService(service) ? "google-workspace" : service === "xero_accounting_api" ? "xero" : service;
export const workspaceAccountId = (id: string, service: WorkspaceOAuthService) =>
  `${accountPrefixes[workspaceOAuthFamily(service)]}${id}`;
export const isWorkspaceAccountId = (id: string) => Object.values(accountPrefixes).some(prefix => id.startsWith(prefix));

export interface GoogleWorkspaceCredential {
  accessToken: string;
  clientId?: string;
  subject?: string;
  scopes: readonly string[];
}

export interface GoogleWorkspaceActionInput {
  actionId: string;
  params?: Record<string, unknown>;
  beforeSend?: () => Promise<void>;
  signal?: AbortSignal;
}

export type GoogleWorkspaceAction = (
  credential: GoogleWorkspaceCredential,
  input: GoogleWorkspaceActionInput,
) => Promise<{ data: unknown; summary?: string }>;
