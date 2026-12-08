import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { McpServerSummary } from '@matrix-os/contracts/public-api/mcp';
import { registerPlatformOperationHandler } from './operation-handlers.js';

/** What these operations read from the Custom MCP broker (`packages/gateway/src/integrations/custom-mcp/broker.ts`). */
export interface McpBrokerServer {
  id: string; name: string; url: string; status: string; enabled: boolean; tools: unknown[];
}
export interface McpServerHandlerDeps {
  resolveUserId(clerkUserId: string): Promise<string | null>;
  list(userId: string): Promise<McpBrokerServer[]>;
  discover(userId: string, serverId: string): Promise<McpBrokerServer>;
  sleep?: (ms: number) => Promise<void>;
}

/** M6: three tries, backing off 0.5 s then 1.5 s, only while the server is unreachable. */
export const MCP_RETRY_ATTEMPTS = 3;
const BACKOFF_MS = [500, 1_500];
const MAX_SERVERS = 100;

const STATUSES = new Set(['ready', 'pending', 'auth_required', 'degraded', 'disabled', 'action_required']);

function hostOf(url: string): string | null {
  const parsed = URL.parse(url);
  return parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.hostname.slice(0, 253) : null;
}

/** The public shape: host only, no credentials or upstream text; `toolCount` stays null until a discovery succeeded. */
export function summarizeMcpServer(server: McpBrokerServer, failure?: McpServerSummary['reason']): McpServerSummary {
  const status = failure ? 'unavailable' : STATUSES.has(server.status) ? server.status as McpServerSummary['status'] : 'unavailable';
  const known = !failure && status !== 'pending' && status !== 'unavailable' && Array.isArray(server.tools);
  const reason: McpServerSummary['reason'] = failure
    ?? (status === 'auth_required' ? 'auth_expired' : status === 'degraded' ? 'unreachable' : status === 'action_required' ? 'unknown' : null);
  return {
    id: server.id.slice(0, 64),
    name: (server.name || 'MCP server').slice(0, 200),
    host: hostOf(server.url),
    status,
    enabled: server.enabled,
    toolCount: known ? Math.min(server.tools.length, 1000) : null,
    reason,
  };
}

function failureReason(error: unknown): McpServerSummary['reason'] | 'not_found' | 'retryable' {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  if (code === 'not_found' || code === 'forbidden') return 'not_found';
  if (code === 'upstream') return 'retryable';
  if (code === 'conflict') return 'conflict';
  if (code === 'invalid') return 'too_many_tools';
  if (code === 'action_required' || code === 'oauth_client_setup_required') return 'managed_elsewhere';
  return 'unknown';
}

export function createMcpServerHandlers(deps: McpServerHandlerDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function list(clerkUserId: string): Promise<AppOsCallReply> {
    const userId = await deps.resolveUserId(clerkUserId);
    if (!userId) return { ok: true, result: { items: [] } };
    const servers = await deps.list(userId);
    return { ok: true, result: { items: servers.slice(0, MAX_SERVERS).map((server) => summarizeMcpServer(server)) } };
  }

  async function retry(clerkUserId: string, serverId: string): Promise<AppOsCallReply> {
    const userId = await deps.resolveUserId(clerkUserId);
    if (!userId) return appOsFailure('not_found');
    let lastReason: McpServerSummary['reason'] = 'unreachable';
    for (let attempt = 1; attempt <= MCP_RETRY_ATTEMPTS; attempt++) {
      try {
        const server = await deps.discover(userId, serverId);
        return { ok: true, result: { server: summarizeMcpServer(server), attempts: attempt } };
      } catch (error: unknown) {
        const reason = failureReason(error);
        if (reason === 'not_found') return appOsFailure('not_found');
        console.warn('[public-api] mcp retry failed', error instanceof Error ? error.name : 'UnknownError', reason);
        if (reason !== 'retryable') { lastReason = reason; break; }
        if (attempt < MCP_RETRY_ATTEMPTS) await sleep(BACKOFF_MS[attempt - 1]!);
      }
    }
    const current = (await deps.list(userId)).find((server) => server.id === serverId);
    if (!current) return appOsFailure('not_found');
    return { ok: true, result: { server: summarizeMcpServer(current, lastReason), attempts: lastReason === 'unreachable' ? MCP_RETRY_ATTEMPTS : 1 } };
  }

  return { list, retry };
}

/** Serves `mcp.servers.list|retry` from the platform's Custom MCP broker. Called once at startup. */
export function registerMcpServerOperations(deps: McpServerHandlerDeps): void {
  const handlers = createMcpServerHandlers(deps);
  registerPlatformOperationHandler('mcp.servers.list', (owner) => handlers.list(owner.clerkUserId));
  registerPlatformOperationHandler('mcp.servers.retry', (owner, input) => handlers.retry(owner.clerkUserId, input.serverId));
}
