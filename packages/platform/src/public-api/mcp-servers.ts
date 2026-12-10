import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { McpServerDiagnostics, McpServerSummary } from '@matrix-os/contracts/public-api/mcp';
import { registerPlatformOperationHandler } from './operation-handlers.js';

/** What these operations read from the Custom MCP broker (`packages/gateway/src/integrations/custom-mcp/broker.ts`). */
export interface McpBrokerServer {
  id: string; name: string; url: string; status: string; enabled: boolean; tools: unknown[]; revision?: number;
}
export type RevisionedMcpDiagnostics = McpServerDiagnostics & { revision: number };
export interface McpServerHandlerDeps {
  resolveUserId(clerkUserId: string): Promise<string | null>;
  list(userId: string): Promise<McpBrokerServer[]>;
  discover(userId: string, serverId: string): Promise<McpBrokerServer>;
  listDiagnostics?(userId: string): Promise<ReadonlyMap<string, RevisionedMcpDiagnostics>>;
  recordDiagnostics?(userId: string, serverId: string, diagnostics: RevisionedMcpDiagnostics): Promise<void>;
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

const TRANSIENT_NET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ECONNABORTED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
/** The Custom MCP client's own transient failures (`custom-mcp/client.ts`): fixed messages, no code. */
const TRANSIENT_CLIENT_MESSAGES = new Set(['Custom MCP request timed out', 'Custom MCP server request failed', 'Custom MCP session capacity exceeded']);

/**
 * Why a discovery failed. The broker's own errors carry a code; network and
 * client errors pass through it as plain errors. Only unreachable is retried.
 */
export function mcpFailureReason(error: unknown): McpServerSummary['reason'] | 'not_found' | 'retryable' {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  if (error instanceof Error && error.name === 'CustomMcpBrokerError') {
    if (code === 'not_found' || code === 'forbidden') return 'not_found';
    if (code === 'conflict') return 'conflict';
    // In discovery, `invalid` and `upstream` are the tool limit (broker.ts discover).
    if (code === 'invalid' || code === 'upstream') return 'too_many_tools';
    if (code === 'action_required' || code === 'oauth_client_setup_required') return 'managed_elsewhere';
    return 'unknown';
  }
  if (TRANSIENT_NET_CODES.has(code)) return 'retryable';
  if (error instanceof Error && TRANSIENT_CLIENT_MESSAGES.has(error.message)) return 'retryable';
  if (error instanceof Error && error.message === 'Custom MCP tool limit exceeded') return 'too_many_tools';
  return 'unknown';
}

export function createMcpServerHandlers(deps: McpServerHandlerDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function list(clerkUserId: string, includeDiagnostics = false): Promise<AppOsCallReply> {
    const userId = await deps.resolveUserId(clerkUserId);
    if (!userId) return { ok: true, result: { items: [] } };
    const servers = await deps.list(userId);
    const diagnostics = includeDiagnostics ? await deps.listDiagnostics?.(userId) : undefined;
    const items = servers.slice(0, MAX_SERVERS).map(server => {
      if (!includeDiagnostics) return summarizeMcpServer(server);
      const saved = diagnostics?.get(server.id);
      if (!saved || saved.revision !== server.revision) {
        const summary = summarizeMcpServer(server);
        return { ...summary, attempts: 0, lastError: summary.reason };
      }
      return { ...summarizeMcpServer(server, saved.lastError), attempts: saved.attempts, lastError: saved.lastError };
    });
    return { ok: true, result: { items } };
  }

  async function retry(clerkUserId: string, serverId: string, includeDiagnostics = false): Promise<AppOsCallReply> {
    const userId = await deps.resolveUserId(clerkUserId);
    if (!userId) return appOsFailure('not_found');
    const original = deps.recordDiagnostics ? (await deps.list(userId)).find(server => server.id === serverId) : undefined;
    if (deps.recordDiagnostics && !original) return appOsFailure('not_found');
    const finish = async (server: McpBrokerServer, attempts: number, lastError: McpServerSummary['reason']): Promise<AppOsCallReply> => {
      if (server.revision !== undefined) await deps.recordDiagnostics?.(userId, serverId, { revision: server.revision, attempts, lastError });
      const summary = summarizeMcpServer(server, lastError);
      return { ok: true, result: { attempts, server: includeDiagnostics ? { ...summary, attempts, lastError } : summary } };
    };
    let lastReason: McpServerSummary['reason'] = 'unreachable';
    let attempts = 0;
    for (let attempt = 1; attempt <= MCP_RETRY_ATTEMPTS; attempt++) {
      attempts = attempt;
      try {
        const server = await deps.discover(userId, serverId);
        return finish(server, attempts, null);
      } catch (error: unknown) {
        const reason = mcpFailureReason(error);
        if (reason === 'not_found') return appOsFailure('not_found');
        console.warn('[public-api] mcp retry failed', error instanceof Error ? error.name : 'UnknownError', reason);
        if (reason !== 'retryable') { lastReason = reason; break; }
        if (attempt < MCP_RETRY_ATTEMPTS) await sleep(BACKOFF_MS[attempt - 1]!);
      }
    }
    const current = (await deps.list(userId)).find((server) => server.id === serverId);
    if (!current) return appOsFailure('not_found');
    // A concurrent edit or connection replacement is already authoritative.
    if (original && current.revision !== original.revision) return appOsFailure('conflict');
    return finish(current, attempts, lastReason);
  }

  return { list, retry };
}

/** Serves `mcp.servers.list|retry` from the platform's Custom MCP broker. Called once at startup. */
export function registerMcpServerOperations(deps: McpServerHandlerDeps): void {
  const handlers = createMcpServerHandlers(deps);
  registerPlatformOperationHandler('mcp.servers.list', (owner, input) => handlers.list(owner.clerkUserId, input.includeDiagnostics));
  registerPlatformOperationHandler('mcp.servers.retry', (owner, input) => handlers.retry(owner.clerkUserId, input.serverId, input.includeDiagnostics));
}
