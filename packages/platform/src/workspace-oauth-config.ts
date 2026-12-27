import { z } from 'zod/v4';
import { timingSafeTokenEquals } from './platform-token.js';
import {
  AIRTABLE_CALLBACK_PATH,
  ASANA_CONNECT_CALLBACK_PATH,
  BOX_CONNECT_CALLBACK_PATH,
  CLICKUP_CONNECT_CALLBACK_PATH,
  DISCORD_CONNECT_CALLBACK_PATH,
  DROPBOX_CONNECT_CALLBACK_PATH,
  GITHUB_CONNECT_CALLBACK_PATH,
  HUBSPOT_CONNECT_CALLBACK_PATH,
  INTERCOM_CONNECT_CALLBACK_PATH,
  JIRA_CONNECT_CALLBACK_PATH,
  LINEAR_CALLBACK_PATH,
  NOTION_CALLBACK_PATH,
  QUICKBOOKS_CONNECT_CALLBACK_PATH,
  SLACK_CONNECT_CALLBACK_PATH,
  STRIPE_CONNECT_CALLBACK_PATH,
  TODOIST_CONNECT_CALLBACK_PATH,
  XERO_CONNECT_CALLBACK_PATH,
  X_CONNECT_CALLBACK_PATH,
  ZENDESK_CONNECT_CALLBACK_PATH,
  ZOOM_CONNECT_CALLBACK_PATH,
} from '@matrix-os/contracts';
import { appOrigin } from './origins.js';

const clientId = z.string().max(512).regex(/^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/).optional();
const clientSecret = z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/).optional();
const config = z.strictObject({ clientId, clientSecret, calendarClientId: clientId, calendarClientSecret: clientSecret,
  docsClientId: clientId, docsClientSecret: clientSecret, sheetsClientId: clientId, sheetsClientSecret: clientSecret,
  contactsClientId: clientId, contactsClientSecret: clientSecret,
  slidesClientId: clientId, slidesClientSecret: clientSecret,
  redirectUri: z.url(), encryptionKey: z.string().min(43).max(64) }).refine(value =>
  !!value.clientId === !!value.clientSecret && !!value.calendarClientId === !!value.calendarClientSecret
  && !!value.docsClientId === !!value.docsClientSecret && !!value.sheetsClientId === !!value.sheetsClientSecret
  && !!value.slidesClientId === !!value.slidesClientSecret
  && !!value.contactsClientId === !!value.contactsClientSecret);

export function loadGoogleWorkspaceConfig(env: NodeJS.ProcessEnv) {
  const credentials = {
    clientId: env.GOOGLE_DRIVE_OAUTH_CLIENT_ID || undefined,
    clientSecret: env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET || undefined,
    calendarClientId: env.GOOGLE_CALENDAR_OAUTH_CLIENT_ID || undefined,
    calendarClientSecret: env.GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET || undefined,
    docsClientId: env.GOOGLE_DOCS_OAUTH_CLIENT_ID || undefined,
    docsClientSecret: env.GOOGLE_DOCS_OAUTH_CLIENT_SECRET || undefined,
    sheetsClientId: env.GOOGLE_SHEETS_OAUTH_CLIENT_ID || undefined,
    sheetsClientSecret: env.GOOGLE_SHEETS_OAUTH_CLIENT_SECRET || undefined,
    slidesClientId: env.GOOGLE_SLIDES_OAUTH_CLIENT_ID || undefined,
    slidesClientSecret: env.GOOGLE_SLIDES_OAUTH_CLIENT_SECRET || undefined,
    contactsClientId: env.GOOGLE_CONTACTS_OAUTH_CLIENT_ID || undefined,
    contactsClientSecret: env.GOOGLE_CONTACTS_OAUTH_CLIENT_SECRET || undefined,
  };
  if (!Object.values(credentials).some(Boolean)) return undefined;
  // Google revocation invalidates every grant across the project's OAuth clients.
  const projects = [credentials.clientId, credentials.calendarClientId, credentials.docsClientId, credentials.sheetsClientId, credentials.slidesClientId, credentials.contactsClientId, env.GMAIL_OAUTH_CLIENT_ID]
    .flatMap(id => id ? [id.split('-', 1)[0]] : []);
  const value = config.safeParse({ ...credentials,
    redirectUri: env.GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL, encryptionKey: env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}/api/integrations/google-workspace/oauth/callback`
    || [env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
    env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, credentials.clientSecret, credentials.calendarClientSecret,
    credentials.docsClientSecret, credentials.sheetsClientSecret, credentials.slidesClientSecret, credentials.contactsClientSecret]
    .some(secret => secret && timingSafeTokenEquals(env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, secret))
    || projects.some((project, index) => projects.indexOf(project) !== index)) {
    throw new Error('Workspace integration configuration unavailable');
  }
  return value.data;
}

const providerConfig = z.strictObject({
  clientSecret: clientSecret.unwrap(),
  redirectUri: z.url(),
  encryptionKey: z.string().min(43).max(64),
});
const linearConfig = providerConfig.extend({
  clientId: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/),
});
export function loadLinearConfig(env: NodeJS.ProcessEnv) {
  if (![env.LINEAR_OAUTH_CLIENT_ID, env.LINEAR_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = opaqueClientConfig.safeParse({ clientId: env.LINEAR_OAUTH_CLIENT_ID, clientSecret: env.LINEAR_OAUTH_CLIENT_SECRET,
    redirectUri: env.LINEAR_OAUTH_CALLBACK_URL, encryptionKey: env.LINEAR_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${LINEAR_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, env.LINEAR_OAUTH_CLIENT_SECRET]
      .some(secret => secret && timingSafeTokenEquals(env.LINEAR_CREDENTIAL_ENCRYPTION_KEY, secret))) {
    throw new Error('Linear integration configuration unavailable');
  }
  return value.data;
}

const slackConfig = providerConfig.extend({
  clientId: z.string().regex(/^\d{1,32}\.\d{1,32}$/),
  clientSecret: clientSecret.unwrap().max(512),
});
export function loadSlackConnectConfig(env: NodeJS.ProcessEnv) {
  const { SLACK_CONNECT_OAUTH_CLIENT_ID, SLACK_CONNECT_OAUTH_CLIENT_SECRET,
    SLACK_CONNECT_OAUTH_CALLBACK_URL, SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![SLACK_CONNECT_OAUTH_CLIENT_ID, SLACK_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = slackConfig.safeParse({ clientId: SLACK_CONNECT_OAUTH_CLIENT_ID, clientSecret: SLACK_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: SLACK_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${SLACK_CONNECT_CALLBACK_PATH}`
    || value.data.clientId === env.SLACK_CLIENT_ID || value.data.clientSecret === env.SLACK_CLIENT_SECRET
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.SLACK_TOKEN_ENCRYPTION_KEY, env.SLACK_CLIENT_SECRET, env.SLACK_SIGNING_SECRET,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, SLACK_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Slack integration configuration unavailable');
  }
  return value.data;
}

const discordSecret = z.string().max(512).regex(/^[A-Za-z0-9._-]+$/);
const discordConfig = providerConfig.extend({ clientId: z.string().regex(/^[1-9]\d{0,19}$/),
  clientSecret: discordSecret, botToken: discordSecret });
export function loadDiscordConnectConfig(env: NodeJS.ProcessEnv) {
  const { DISCORD_CONNECT_OAUTH_CLIENT_ID, DISCORD_CONNECT_OAUTH_CLIENT_SECRET, DISCORD_CONNECT_BOT_TOKEN,
    DISCORD_CONNECT_OAUTH_CALLBACK_URL, DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![DISCORD_CONNECT_OAUTH_CLIENT_ID, DISCORD_CONNECT_OAUTH_CLIENT_SECRET, DISCORD_CONNECT_BOT_TOKEN].some(Boolean)) return undefined;
  const value = discordConfig.safeParse({ clientId: DISCORD_CONNECT_OAUTH_CLIENT_ID, clientSecret: DISCORD_CONNECT_OAUTH_CLIENT_SECRET,
    botToken: DISCORD_CONNECT_BOT_TOKEN, redirectUri: DISCORD_CONNECT_OAUTH_CALLBACK_URL,
    encryptionKey: DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${DISCORD_CONNECT_CALLBACK_PATH}`
    || value.data.clientSecret === value.data.botToken
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.SLACK_TOKEN_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, DISCORD_CONNECT_OAUTH_CLIENT_SECRET, DISCORD_CONNECT_BOT_TOKEN]
      .some(secret => secret && secret === DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Discord integration configuration unavailable');
  }
  return value.data;
}

const githubConfig = providerConfig.extend({ clientId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/), clientSecret: clientSecret.unwrap().max(512) });
export function loadGitHubConnectConfig(env: NodeJS.ProcessEnv) {
  const { GITHUB_CONNECT_OAUTH_CLIENT_ID, GITHUB_CONNECT_OAUTH_CLIENT_SECRET,
    GITHUB_CONNECT_OAUTH_CALLBACK_URL, GITHUB_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![GITHUB_CONNECT_OAUTH_CLIENT_ID, GITHUB_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = githubConfig.safeParse({ clientId: GITHUB_CONNECT_OAUTH_CLIENT_ID, clientSecret: GITHUB_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: GITHUB_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: GITHUB_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${GITHUB_CONNECT_CALLBACK_PATH}`
    || value.data.clientId === env.MCP_OAUTH_GITHUB_CLIENT_ID || value.data.clientSecret === env.MCP_OAUTH_GITHUB_CLIENT_SECRET
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY,
      env.LINEAR_CREDENTIAL_ENCRYPTION_KEY, env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, GITHUB_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === GITHUB_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('GitHub integration configuration unavailable');
  }
  return value.data;
}

const notionConfig = providerConfig.extend({ clientId: z.uuid() });

export function loadNotionConfig(env: NodeJS.ProcessEnv) {
  const { NOTION_OAUTH_CLIENT_ID, NOTION_OAUTH_CLIENT_SECRET, NOTION_OAUTH_CALLBACK_URL, NOTION_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![NOTION_OAUTH_CLIENT_ID, NOTION_OAUTH_CLIENT_SECRET, NOTION_OAUTH_CALLBACK_URL, NOTION_CREDENTIAL_ENCRYPTION_KEY].some(Boolean)) return undefined;
  const value = notionConfig.safeParse({ clientId: NOTION_OAUTH_CLIENT_ID, clientSecret: NOTION_OAUTH_CLIENT_SECRET,
    redirectUri: NOTION_OAUTH_CALLBACK_URL, encryptionKey: NOTION_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${NOTION_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
      env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, NOTION_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === NOTION_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Integration configuration unavailable');
  }
  return value.data;
}

const jiraConfig = providerConfig.extend({ clientId: z.string().max(512).regex(/^[A-Za-z0-9._-]+$/) });
export function loadJiraConnectConfig(env: NodeJS.ProcessEnv) {
  const { JIRA_CONNECT_OAUTH_CLIENT_ID, JIRA_CONNECT_OAUTH_CLIENT_SECRET,
    JIRA_CONNECT_OAUTH_CALLBACK_URL, JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![JIRA_CONNECT_OAUTH_CLIENT_ID, JIRA_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = jiraConfig.safeParse({ clientId: JIRA_CONNECT_OAUTH_CLIENT_ID, clientSecret: JIRA_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: JIRA_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${JIRA_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, JIRA_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Jira integration configuration unavailable');
  }
  return value.data;
}

const opaqueClientConfig = providerConfig.extend({ clientId: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/) });

export function loadDropboxConnectConfig(env: NodeJS.ProcessEnv) {
  const { DROPBOX_CONNECT_OAUTH_CLIENT_ID, DROPBOX_CONNECT_OAUTH_CLIENT_SECRET,
    DROPBOX_CONNECT_OAUTH_CALLBACK_URL, DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![DROPBOX_CONNECT_OAUTH_CLIENT_ID, DROPBOX_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = opaqueClientConfig.safeParse({ clientId: DROPBOX_CONNECT_OAUTH_CLIENT_ID, clientSecret: DROPBOX_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: DROPBOX_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${DROPBOX_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET,
      DROPBOX_CONNECT_OAUTH_CLIENT_SECRET].some(secret => secret && secret === DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Dropbox integration configuration unavailable');
  }
  return value.data;
}

export function loadBoxConnectConfig(env: NodeJS.ProcessEnv) {
  const { BOX_CONNECT_OAUTH_CLIENT_ID, BOX_CONNECT_OAUTH_CLIENT_SECRET,
    BOX_CONNECT_OAUTH_CALLBACK_URL, BOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![BOX_CONNECT_OAUTH_CLIENT_ID, BOX_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = opaqueClientConfig.safeParse({ clientId: BOX_CONNECT_OAUTH_CLIENT_ID, clientSecret: BOX_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: BOX_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: BOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${BOX_CONNECT_CALLBACK_PATH}`
    || value.data.clientId === env.MCP_OAUTH_BOX_CLIENT_ID || value.data.clientSecret === env.MCP_OAUTH_BOX_CLIENT_SECRET
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.MCP_OAUTH_BOX_CLIENT_SECRET,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, BOX_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === BOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Box integration configuration unavailable');
  }
  return value.data;
}

export function loadZendeskConnectConfig(env: NodeJS.ProcessEnv) {
  const { ZENDESK_CONNECT_OAUTH_CLIENT_ID, ZENDESK_CONNECT_OAUTH_CLIENT_SECRET,
    ZENDESK_CONNECT_OAUTH_CALLBACK_URL, ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![ZENDESK_CONNECT_OAUTH_CLIENT_ID, ZENDESK_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = opaqueClientConfig.safeParse({ clientId: ZENDESK_CONNECT_OAUTH_CLIENT_ID, clientSecret: ZENDESK_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: ZENDESK_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${ZENDESK_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
      env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, ZENDESK_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Zendesk integration configuration unavailable');
  }
  return value.data;
}

const asanaConfig = providerConfig.extend({ clientId: z.string().regex(/^[1-9]\d{0,31}$/) });
export function loadAsanaConnectConfig(env: NodeJS.ProcessEnv) {
  const { ASANA_CONNECT_OAUTH_CLIENT_ID, ASANA_CONNECT_OAUTH_CLIENT_SECRET,
    ASANA_CONNECT_OAUTH_CALLBACK_URL, ASANA_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![ASANA_CONNECT_OAUTH_CLIENT_ID, ASANA_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = asanaConfig.safeParse({ clientId: ASANA_CONNECT_OAUTH_CLIENT_ID, clientSecret: ASANA_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: ASANA_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: ASANA_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${ASANA_CONNECT_CALLBACK_PATH}`
    || value.data.clientId === env.MCP_OAUTH_ASANA_CLIENT_ID || value.data.clientSecret === env.MCP_OAUTH_ASANA_CLIENT_SECRET
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, ASANA_CONNECT_OAUTH_CLIENT_SECRET,
      env.MCP_OAUTH_ASANA_CLIENT_SECRET].some(secret => secret && secret === ASANA_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Asana integration configuration unavailable');
  }
  return value.data;
}

export function loadIntercomConnectConfig(env: NodeJS.ProcessEnv) {
  const { INTERCOM_CONNECT_OAUTH_CLIENT_ID, INTERCOM_CONNECT_OAUTH_CLIENT_SECRET,
    INTERCOM_CONNECT_OAUTH_CALLBACK_URL, INTERCOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![INTERCOM_CONNECT_OAUTH_CLIENT_ID, INTERCOM_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = opaqueClientConfig.safeParse({ clientId: INTERCOM_CONNECT_OAUTH_CLIENT_ID, clientSecret: INTERCOM_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: INTERCOM_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: INTERCOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${INTERCOM_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, INTERCOM_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === INTERCOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Intercom integration configuration unavailable');
  }
  return value.data;
}

const airtableConfig = providerConfig.extend({ clientId: z.string().regex(/^[A-Za-z0-9_-]{1,512}$/) });

export function loadAirtableConfig(env: NodeJS.ProcessEnv) {
  const { AIRTABLE_OAUTH_CLIENT_ID, AIRTABLE_OAUTH_CLIENT_SECRET, AIRTABLE_OAUTH_CALLBACK_URL, AIRTABLE_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![AIRTABLE_OAUTH_CLIENT_ID, AIRTABLE_OAUTH_CLIENT_SECRET, AIRTABLE_OAUTH_CALLBACK_URL, AIRTABLE_CREDENTIAL_ENCRYPTION_KEY].some(Boolean)) return undefined;
  const value = airtableConfig.safeParse({ clientId: AIRTABLE_OAUTH_CLIENT_ID, clientSecret: AIRTABLE_OAUTH_CLIENT_SECRET,
    redirectUri: AIRTABLE_OAUTH_CALLBACK_URL, encryptionKey: AIRTABLE_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${AIRTABLE_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.NOTION_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, AIRTABLE_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === AIRTABLE_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Integration configuration unavailable');
  }
  return value.data;
}

const clickupConfig = providerConfig.extend({ clientId: z.string().min(1).max(512).regex(/^[A-Za-z0-9._-]+$/) });
export function loadClickUpConnectConfig(env: NodeJS.ProcessEnv) {
  const { CLICKUP_CONNECT_OAUTH_CLIENT_ID, CLICKUP_CONNECT_OAUTH_CLIENT_SECRET,
    CLICKUP_CONNECT_OAUTH_CALLBACK_URL, CLICKUP_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![CLICKUP_CONNECT_OAUTH_CLIENT_ID, CLICKUP_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = clickupConfig.safeParse({
    clientId: CLICKUP_CONNECT_OAUTH_CLIENT_ID,
    clientSecret: CLICKUP_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: CLICKUP_CONNECT_OAUTH_CALLBACK_URL,
    encryptionKey: CLICKUP_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
  });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${CLICKUP_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET,
      CLICKUP_CONNECT_OAUTH_CLIENT_SECRET].some(secret => secret && secret === CLICKUP_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('ClickUp integration configuration unavailable');
  }
  return value.data;
}

const todoistConfig = jiraConfig.extend({ clientSecret: z.string().min(1).max(4096).regex(/^[!-~]+$/) });
export function loadTodoistConnectConfig(env: NodeJS.ProcessEnv) {
  const { TODOIST_CONNECT_OAUTH_CLIENT_ID, TODOIST_CONNECT_OAUTH_CLIENT_SECRET,
    TODOIST_CONNECT_OAUTH_CALLBACK_URL, TODOIST_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![TODOIST_CONNECT_OAUTH_CLIENT_ID, TODOIST_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = todoistConfig.safeParse({ clientId: TODOIST_CONNECT_OAUTH_CLIENT_ID, clientSecret: TODOIST_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: TODOIST_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: TODOIST_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${TODOIST_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET,
      TODOIST_CONNECT_OAUTH_CLIENT_SECRET].some(secret => secret && secret === TODOIST_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Todoist integration configuration unavailable');
  }
  return value.data;
}

const hubspotConfig = opaqueClientConfig.extend({ clientId: z.uuid() });

export function loadHubSpotConnectConfig(env: NodeJS.ProcessEnv) {
  const { HUBSPOT_CONNECT_OAUTH_CLIENT_ID, HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET,
    HUBSPOT_CONNECT_OAUTH_CALLBACK_URL, HUBSPOT_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![HUBSPOT_CONNECT_OAUTH_CLIENT_ID, HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET,
    HUBSPOT_CONNECT_OAUTH_CALLBACK_URL, HUBSPOT_CONNECT_CREDENTIAL_ENCRYPTION_KEY].some(Boolean)) return undefined;
  const value = hubspotConfig.safeParse({ clientId: HUBSPOT_CONNECT_OAUTH_CLIENT_ID, clientSecret: HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: HUBSPOT_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: HUBSPOT_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${HUBSPOT_CONNECT_CALLBACK_PATH}`
    || value.data.clientId === env.MCP_OAUTH_HUBSPOT_CLIENT_ID || value.data.clientSecret === env.MCP_OAUTH_HUBSPOT_CLIENT_SECRET
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
      env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === HUBSPOT_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('HubSpot integration configuration unavailable');
  }
  return value.data;
}

const stripeConfig = z.strictObject({ clientId: z.string().regex(/^ca_[A-Za-z0-9]{1,128}$/),
  developerKey: z.string().regex(/^rk_(test|live)_[A-Za-z0-9]{8,490}$/), redirectUri: z.url(), encryptionKey: z.string().min(43).max(64) });

export function loadStripeConnectConfig(env: NodeJS.ProcessEnv) {
  const { STRIPE_CONNECT_OAUTH_CLIENT_ID, STRIPE_CONNECT_OAUTH_DEVELOPER_KEY,
    STRIPE_CONNECT_OAUTH_CALLBACK_URL, STRIPE_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![STRIPE_CONNECT_OAUTH_CLIENT_ID, STRIPE_CONNECT_OAUTH_DEVELOPER_KEY].some(Boolean)) return undefined;
  const value = stripeConfig.safeParse({ clientId: STRIPE_CONNECT_OAUTH_CLIENT_ID, developerKey: STRIPE_CONNECT_OAUTH_DEVELOPER_KEY,
    redirectUri: STRIPE_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: STRIPE_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${STRIPE_CONNECT_CALLBACK_PATH}`
    || value.data.developerKey === env.STRIPE_SECRET_KEY
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
      env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, env.STRIPE_SECRET_KEY, STRIPE_CONNECT_OAUTH_DEVELOPER_KEY]
      .some(secret => secret && secret === STRIPE_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Stripe integration configuration unavailable');
  }
  return value.data;
}

const xeroConfig = providerConfig.extend({ clientId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
export function loadXeroConnectConfig(env: NodeJS.ProcessEnv) {
  const { XERO_CONNECT_OAUTH_CLIENT_ID, XERO_CONNECT_OAUTH_CLIENT_SECRET,
    XERO_CONNECT_OAUTH_CALLBACK_URL, XERO_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![XERO_CONNECT_OAUTH_CLIENT_ID, XERO_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = xeroConfig.safeParse({ clientId: XERO_CONNECT_OAUTH_CLIENT_ID, clientSecret: XERO_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: XERO_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: XERO_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${XERO_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
      env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, XERO_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === XERO_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('Xero integration configuration unavailable');
  }
  return value.data;
}

const quickBooksConfig = opaqueClientConfig.extend({ environment: z.enum(['sandbox', 'production']) });

export function loadQuickBooksConnectConfig(env: NodeJS.ProcessEnv) {
  const { QUICKBOOKS_CONNECT_OAUTH_CLIENT_ID, QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET,
    QUICKBOOKS_CONNECT_OAUTH_CALLBACK_URL, QUICKBOOKS_CONNECT_CREDENTIAL_ENCRYPTION_KEY, QUICKBOOKS_CONNECT_ENVIRONMENT } = env;
  if (![QUICKBOOKS_CONNECT_OAUTH_CLIENT_ID, QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = quickBooksConfig.safeParse({ clientId: QUICKBOOKS_CONNECT_OAUTH_CLIENT_ID, clientSecret: QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: QUICKBOOKS_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: QUICKBOOKS_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
    environment: QUICKBOOKS_CONNECT_ENVIRONMENT });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${QUICKBOOKS_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === QUICKBOOKS_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('QuickBooks integration configuration unavailable');
  }
  return value.data;
}

const zoomConfig = opaqueClientConfig.extend({ webhookSecret: z.string().min(1).max(512).regex(/^[A-Za-z0-9._-]+$/) });
export function loadZoomConnectConfig(env: NodeJS.ProcessEnv) {
  const { ZOOM_CONNECT_OAUTH_CLIENT_ID, ZOOM_CONNECT_OAUTH_CLIENT_SECRET,
    ZOOM_CONNECT_OAUTH_CALLBACK_URL, ZOOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY, ZOOM_CONNECT_WEBHOOK_SECRET } = env;
  if (![ZOOM_CONNECT_OAUTH_CLIENT_ID, ZOOM_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = zoomConfig.safeParse({ clientId: ZOOM_CONNECT_OAUTH_CLIENT_ID, clientSecret: ZOOM_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: ZOOM_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: ZOOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY, webhookSecret: ZOOM_CONNECT_WEBHOOK_SECRET });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${ZOOM_CONNECT_CALLBACK_PATH}`
    || value.data.clientSecret === value.data.webhookSecret
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, value.data.clientSecret, value.data.webhookSecret]
      .some(secret => secret && secret === value.data.encryptionKey)) {
    throw new Error('Zoom integration configuration unavailable');
  }
  return value.data;
}

export function loadXConnectConfig(env: NodeJS.ProcessEnv) {
  const { X_CONNECT_OAUTH_CLIENT_ID, X_CONNECT_OAUTH_CLIENT_SECRET,
    X_CONNECT_OAUTH_CALLBACK_URL, X_CONNECT_CREDENTIAL_ENCRYPTION_KEY } = env;
  if (![X_CONNECT_OAUTH_CLIENT_ID, X_CONNECT_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = opaqueClientConfig.safeParse({ clientId: X_CONNECT_OAUTH_CLIENT_ID, clientSecret: X_CONNECT_OAUTH_CLIENT_SECRET,
    redirectUri: X_CONNECT_OAUTH_CALLBACK_URL, encryptionKey: X_CONNECT_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}${X_CONNECT_CALLBACK_PATH}`
    || [env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.LINEAR_CREDENTIAL_ENCRYPTION_KEY,
      env.SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY,
      env.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY,
      env.PIPEDREAM_CLIENT_SECRET, env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, X_CONNECT_OAUTH_CLIENT_SECRET]
      .some(secret => secret && secret === X_CONNECT_CREDENTIAL_ENCRYPTION_KEY)) {
    throw new Error('X integration configuration unavailable');
  }
  return value.data;
}

export type WorkspaceProviderConfigs = {
  googleDrive?: ReturnType<typeof loadGoogleWorkspaceConfig>;
  linear?: ReturnType<typeof loadLinearConfig>;
  slack?: ReturnType<typeof loadSlackConnectConfig>;
  discord?: ReturnType<typeof loadDiscordConnectConfig>;
  github?: ReturnType<typeof loadGitHubConnectConfig>;
  notion?: ReturnType<typeof loadNotionConfig>;
  jira?: ReturnType<typeof loadJiraConnectConfig>;
  dropbox?: ReturnType<typeof loadDropboxConnectConfig>;
  box?: ReturnType<typeof loadBoxConnectConfig>;
  zendesk?: ReturnType<typeof loadZendeskConnectConfig>;
  asana?: ReturnType<typeof loadAsanaConnectConfig>;
  intercom?: ReturnType<typeof loadIntercomConnectConfig>;
  airtable?: ReturnType<typeof loadAirtableConfig>;
  twitter?: ReturnType<typeof loadXConnectConfig>;
  zoom?: ReturnType<typeof loadZoomConnectConfig>;
  quickbooks?: ReturnType<typeof loadQuickBooksConnectConfig>;
  xero?: ReturnType<typeof loadXeroConnectConfig>;
  stripe?: ReturnType<typeof loadStripeConnectConfig>;
  hubspot?: ReturnType<typeof loadHubSpotConnectConfig>;
  todoist?: ReturnType<typeof loadTodoistConnectConfig>;
  clickup?: ReturnType<typeof loadClickUpConnectConfig>;
};

export function loadPlatformWorkspaceConfig(env: NodeJS.ProcessEnv): WorkspaceProviderConfigs | undefined {
  const config = {
    googleDrive: loadGoogleWorkspaceConfig(env),
    linear: loadLinearConfig(env),
    slack: loadSlackConnectConfig(env),
    discord: loadDiscordConnectConfig(env),
    jira: loadJiraConnectConfig(env),
    dropbox: loadDropboxConnectConfig(env),
    zendesk: loadZendeskConnectConfig(env),
    github: loadGitHubConnectConfig(env),
    notion: loadNotionConfig(env),
    box: loadBoxConnectConfig(env),
    asana: loadAsanaConnectConfig(env),
    intercom: loadIntercomConnectConfig(env),
    airtable: loadAirtableConfig(env),
    twitter: loadXConnectConfig(env),
    zoom: loadZoomConnectConfig(env),
    quickbooks: loadQuickBooksConnectConfig(env),
    xero: loadXeroConnectConfig(env),
    stripe: loadStripeConnectConfig(env),
    hubspot: loadHubSpotConnectConfig(env),
    todoist: loadTodoistConnectConfig(env),
    clickup: loadClickUpConnectConfig(env),
  };
  return Object.values(config).some(Boolean) ? config : undefined;
}
