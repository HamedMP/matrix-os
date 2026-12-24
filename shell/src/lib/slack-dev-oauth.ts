import { MatrixComputerListSchema } from '@matrix-os/contracts';
import {
  SLACK_DEV_OAUTH_CONFIG_PATH,
  SLACK_DEV_OAUTH_FINISH_PATH,
  SLACK_DEV_OAUTH_TICKET_MAX_LENGTH,
  SlackDevHandleSchema,
  SlackDevOAuthBrowserConfigSchema,
  SlackDevOAuthTicketSchema,
  slackDevOAuthCompletionPath,
  type SlackDevOAuthBrowserConfig,
} from '@matrix-os/contracts/slack-bridge';
import {
  refreshSlackOAuthToken,
  slackOAuthFailure,
  type SlackOAuthResult,
  type SlackOAuthTokenReader,
} from './slack-oauth-completion';
import { slackDevOAuthHandle } from './slack-dev-oauth-privacy';

type SlackOAuthFailure = Exclude<SlackOAuthResult, 'connected'>;

export function readSlackDevOAuthLocation(url: URL): {
  handle: string;
  ticket?: string;
  error?: 'cancelled' | 'invalid';
} | null {
  const handle = slackDevOAuthHandle(url);
  if (!handle || url.search) return null;
  if (!url.hash) return { handle };
  if (url.hash === '#error=access_denied') return { handle, error: 'cancelled' };
  if (url.hash.length > '#ticket='.length + SLACK_DEV_OAUTH_TICKET_MAX_LENGTH) return { handle, error: 'invalid' };
  const params = new URLSearchParams(url.hash.slice(1));
  if (params.size !== 1) return { handle, error: 'invalid' };
  const parsed = SlackDevOAuthTicketSchema.safeParse({ ticket: params.get('ticket') });
  return parsed.success ? { handle, ticket: parsed.data.ticket } : { handle, error: 'invalid' };
}

export async function loadSlackDevOAuthConfig(handle: string,
  fetchImpl: typeof fetch = fetch): Promise<SlackDevOAuthBrowserConfig | null> {
  if (!SlackDevHandleSchema.safeParse(handle).success) return null;
  try {
    const response = await fetchImpl(`/vm/${handle}${SLACK_DEV_OAUTH_CONFIG_PATH}`, {
      credentials: 'same-origin', signal: AbortSignal.timeout(10_000),
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) return null;
    const parsed = SlackDevOAuthBrowserConfigSchema.safeParse(await response.json());
    return parsed.success && parsed.data.handle === handle ? parsed.data : null;
  } catch (error: unknown) {
    console.warn('[slack-dev] setup unavailable', error instanceof Error ? error.name : 'UnknownError');
    return null;
  }
}

/** Discover only the signed-in owner's existing Dev connection. Never select a computer or start OAuth. */
export async function findSlackDevSetupPath(signal: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch('/api/auth/computers', {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) return null;
    const inventory = MatrixComputerListSchema.safeParse(await response.json());
    // The schema rejects duplicate runtime slots and invalid handle / gateway pairs.
    if (signal.aborted || !inventory.success || inventory.data.hasMore) return null;
    const dev = inventory.data.items.find(item => item.runtimeSlot === 'dev');
    if (!dev || dev.kind !== 'customer' || dev.availability !== 'available') return null;
    const config = await loadSlackDevOAuthConfig(dev.handle);
    return config && !signal.aborted ? slackDevOAuthCompletionPath(config.handle) : null;
  } catch (error: unknown) {
    if (!signal.aborted) console.warn('[slack-dev] inventory unavailable', error instanceof Error ? error.name : 'UnknownError');
    return null;
  }
}

async function postSlackDevOAuth(config: SlackDevOAuthBrowserConfig, path: '/api/slack/install' | typeof SLACK_DEV_OAUTH_FINISH_PATH,
  body: object, getToken: SlackOAuthTokenReader, fetchImpl: typeof fetch): Promise<{ data: unknown } | { status: SlackOAuthFailure }> {
  if (!SlackDevOAuthBrowserConfigSchema.safeParse(config).success) return { status: 'unavailable' };
  return postSlackBrowserRequest(config.platformOrigin,path,body,getToken,fetchImpl);
}

async function postSlackBrowserRequest(origin:string, path:string, body:object, getToken:SlackOAuthTokenReader,
  fetchImpl:typeof fetch):Promise<{data:unknown}|{status:SlackOAuthFailure}> {
  try {
    const token = await refreshSlackOAuthToken(getToken);
    if (!token) return { status: 'signed_out' };
    const response = await fetchImpl(origin + path, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body), credentials: 'omit', signal: AbortSignal.timeout(10_000),
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) return { status: slackOAuthFailure(response.status) };
    return { data: await response.json() };
  } catch (error: unknown) {
    console.warn('[slack-dev] OAuth request unavailable', error instanceof Error ? error.name : 'UnknownError');
    return { status: 'unavailable' };
  }
}

export async function startSlackDevOAuth(config: SlackDevOAuthBrowserConfig,
  getToken: SlackOAuthTokenReader, fetchImpl: typeof fetch = fetch): Promise<{ status: SlackOAuthFailure } | { authorizationUrl: string }> {
  const result = await postSlackDevOAuth(config, '/api/slack/install', { organizationId: config.organizationId }, getToken, fetchImpl);
  if ('status' in result) return result;
  const payload = result.data;
  if (payload && typeof payload === 'object' && 'url' in payload && typeof payload.url === 'string'
    && payload.url.length <= 4_096 && URL.canParse(payload.url)) {
    const url = new URL(payload.url);
    if (url.origin === 'https://slack.com' && url.pathname === '/oauth/v2/authorize'
      && !url.username && !url.password && !url.hash
      && url.searchParams.get('redirect_uri') === config.platformOrigin + '/api/slack/oauth/callback'
      && url.searchParams.get('scope') === 'channels:history,channels:read' && !url.searchParams.has('user_scope')) {
      return { authorizationUrl: url.href };
    }
  }
  return { status: 'unavailable' };
}

export async function finishSlackDevOAuth(config: SlackDevOAuthBrowserConfig, ticket: string,
  getToken: SlackOAuthTokenReader, fetchImpl: typeof fetch = fetch): Promise<SlackOAuthResult> {
  const request = SlackDevOAuthTicketSchema.safeParse({ ticket });
  if (!request.success) return 'unavailable';
  const result = await postSlackDevOAuth(config, SLACK_DEV_OAUTH_FINISH_PATH, request.data, getToken, fetchImpl);
  if ('status' in result) return result.status;
  const data = result.data;
  return data !== null && typeof data === 'object' && 'connected' in data && data.connected === true ? 'connected' : 'unavailable';
}

// Only the Preview operator can select the callback. URL parameters never supply a token destination.
export type SlackSharedBrowserConfig = { handle:string; platformOrigin:string; organizationId:string; teamId:string };
export function sharedBrowserConfig(value:unknown, handle:string | undefined):SlackSharedBrowserConfig | null {
  if (!handle || !/^pv-[1-9][0-9]{0,8}-[0-9a-f]{8}$/.test(handle) || !value || typeof value!=='object') return null;
  const c = value as Partial<SlackSharedBrowserConfig>;
  if (c.handle!==handle || typeof c.platformOrigin!=='string'
    || !/^https:\/\/pr-[1-9][0-9]{0,8}---matrix-platform-preview-[a-z0-9]+(?:-[a-z0-9]+)*\.a\.run\.app$/.test(c.platformOrigin)
    || typeof c.organizationId !=='string' || !/^org_[A-Za-z0-9_-]{1,124}$/.test(c.organizationId)
    || typeof c.teamId !=='string' || !/^T[A-Z0-9]{2,63}$/.test(c.teamId)) return null;
  return {handle,platformOrigin:c.platformOrigin,organizationId:c.organizationId,teamId:c.teamId};
}

export type SharedAction = {kind:'install'} | {kind:'link'|'ticket'; value:string};
export function sharedAction(url:URL):SharedAction | null {
  if (url.search) return null;
  if (!url.hash) return {kind:'install'};
  const args=new URLSearchParams(url.hash.slice(1));
  if (args.size!==1) return null;
  const link=args.get('link');
  if (link && /^[a-zA-Z0-9_-]{43}$/.test(link)) return {kind:'link',value:link};
  const ticket=SlackDevOAuthTicketSchema.safeParse({ticket:args.get('ticket')});
  return ticket.success ? {kind:'ticket',value:ticket.data.ticket} : null;
}

export async function submitSharedAction(config:SlackSharedBrowserConfig, action:SharedAction,
  getToken:SlackOAuthTokenReader, fetchImpl:typeof fetch=fetch): Promise<'installed'|'linked'|'failed'|{url:string}> {
  if (!sharedBrowserConfig(config,config.handle)) return 'failed';
  const {platformOrigin,organizationId,teamId}=config;
  const result = action.kind==='install'
    ? await postSlackBrowserRequest(platformOrigin,'/api/slack/install',{organizationId},getToken,fetchImpl)
    : action.kind==='link'
      ? await postSlackBrowserRequest(platformOrigin,'/api/slack/link/complete',{token:action.value},getToken,fetchImpl)
      : await postSlackBrowserRequest(platformOrigin,SLACK_DEV_OAUTH_FINISH_PATH,{ticket:action.value},getToken,fetchImpl);
  if (!('data' in result) || !result.data || typeof result.data!=='object') return 'failed';
  const data=result.data;
  if (action.kind==='install') {
    const {validateSlackInstallUrl}=await import('./slack-install');
    const url=validateSlackInstallUrl('url' in data ? data.url : null,platformOrigin);
    if (!url) return 'failed';
    const params=new URL(url).searchParams;
    if (params.get('team')!==teamId || params.get('scope')!=='groups:history,groups:read,im:history,chat:write') return 'failed';
    return {url};
  }
  if (!('connected' in data) || data.connected!==true) return 'failed';
  if (action.kind==='link') return 'linked';
  return 'teamId' in data && data.teamId===teamId ? 'installed' : 'failed';
}
