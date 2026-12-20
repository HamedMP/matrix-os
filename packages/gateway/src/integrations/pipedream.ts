import { isOutlookAccountId } from "./outlook/account-id.js";
import type { createNativeUnusedLabelDelete } from './native-gmail/unused-label.js';
import { createGuardedPipedreamGmailRequest } from "./pipedream-gmail-request.js";
import type { BeforeGmailSend } from "./gmail-send-admission.js";
import { createBoundedFinanceAction } from "./finance-write-request.js";
import { createBoundedManagedAction } from "./bounded-managed-action.js";
import { collectPipedreamPages } from "./pipedream-pagination.js";
import { createBoundedPipedreamGet } from "./pipedream-bounded-get.js";
import { createBoundedPipedreamLabels } from "./pipedream-bounded-labels.js";
import { createDriveContentReader } from "./drive-content.js";
import { createReadCoalescer, proxyReadKey } from "./read-coalescer.js";

export interface PipedreamConfig {
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment?: string;
}

export interface DiscoveredAction {
  key: string;
  name: string;
  description?: string;
}

export interface RunActionResult {
  exports: unknown;
  ret: unknown;
}

export interface PipedreamConnectClient {
  boundedFinanceAction?: ReturnType<typeof createBoundedFinanceAction>;
  boundedManagedAction?: ReturnType<typeof createBoundedManagedAction>;
  readDriveFile?: ReturnType<typeof createDriveContentReader>;
  /** Available only to the bound recipe read path; ordinary integration calls stay unchanged. */
  boundedGmailGet?: ReturnType<typeof createBoundedPipedreamGet>;
  boundedGmailLabels?: ReturnType<typeof createBoundedPipedreamLabels>;
  /** Native-only empty-label cleanup; legacy transports do not implement this. */
  deleteUnusedGmailLabel?: ReturnType<typeof createNativeUnusedLabelDelete>;
  createConnectToken(
    externalUserId: string,
    redirects?: {
      successRedirectUri?: string;
      errorRedirectUri?: string;
      webhookUri?: string;
      expiresIn?: number;
      scope?: string;
    },
  ): Promise<{ token: string; expiresAt: string; connectLinkUrl: string }>;

  getOAuthUrl(connectLinkUrl: string, app: string): string;

  callAction(opts: {
    externalUserId: string;
    accountId: string;
    url: string;
    body: Record<string, unknown>;
    headers?: Record<string, string>;
  }, beforeSend?: BeforeGmailSend, parentSignal?: AbortSignal): Promise<unknown>;

  discoverActions(appSlug: string): Promise<DiscoveredAction[]>;

  runAction(opts: {
    externalUserId: string;
    componentKey: string;
    configuredProps: Record<string, unknown>;
  }): Promise<RunActionResult>;

  proxyGet(opts: {
    externalUserId: string;
    accountId: string;
    url: string;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  }, beforeSend?: BeforeGmailSend, parentSignal?: AbortSignal): Promise<unknown>;

  proxyPost(opts: {
    externalUserId: string;
    accountId: string;
    url: string;
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
  }, beforeSend?: BeforeGmailSend, parentSignal?: AbortSignal): Promise<unknown>;

  proxyPut(opts: {
    externalUserId: string;
    accountId: string;
    url: string;
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
  }, beforeSend?: BeforeGmailSend, parentSignal?: AbortSignal): Promise<unknown>;

  proxyPatch(opts: {
    externalUserId: string;
    accountId: string;
    url: string;
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
  }, beforeSend?: BeforeGmailSend, parentSignal?: AbortSignal): Promise<unknown>;

  proxyDelete(opts: {
    externalUserId: string;
    accountId: string;
    url: string;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  }, beforeSend?: BeforeGmailSend, parentSignal?: AbortSignal): Promise<unknown>;

  revokeAccount(accountId: string): Promise<void>;

  listAccounts(externalUserId: string): Promise<Array<{
    id: string;
    app: string;
    email?: string;
  }>>;

  inspectAccount?(accountId: string): Promise<{ id: string; externalUserId?: string; app?: string; healthy: boolean; dead: boolean; email?: string }>;

  getAppInfo(slug: string): Promise<{ name: string; imgSrc: string; description?: string } | null>;
}

const API_TIMEOUT_SECONDS = 10;
const ACTION_TIMEOUT_SECONDS = 30;
// Billable executions must not be repeated invisibly, especially writes.
const executionOptions = (seconds: number, parentSignal?: AbortSignal) => ({ timeoutInSeconds: seconds, maxRetries: 0,
  abortSignal: parentSignal ? AbortSignal.any([parentSignal, AbortSignal.timeout(seconds * 1000)]) : AbortSignal.timeout(seconds * 1000) });

/** Matrix account markers must never enter the paid legacy transport, even during rollback. */
function assertLegacyAccountId(accountId: unknown): void {
  if (typeof accountId === "string" && (accountId.startsWith("gmail_") || isOutlookAccountId(accountId))) {
    throw new Error("Integration unavailable");
  }
}
function assertLegacyInput(input: unknown): void {
  if (typeof input === "object" && input !== null && "accountId" in input) assertLegacyAccountId(input.accountId);
}
function assertLegacyAuthProvision(input: unknown): void {
  if (typeof input === "object" && input !== null && "authProvisionId" in input) assertLegacyAccountId(input.authProvisionId);
}

type PipedreamProjectEnvironment = "development" | "production";

function normalizePipedreamProjectEnvironment(
  value: string | undefined,
): PipedreamProjectEnvironment {
  if (value === undefined || value.trim() === "") {
    return "production";
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === "development" || normalized === "production") {
    return normalized;
  }

  throw new Error(`Invalid Pipedream project environment: "${value}"`);
}

export async function createPipedreamClient(
  config: PipedreamConfig,
): Promise<PipedreamConnectClient> {
  const { PipedreamClient } = await import("@pipedream/sdk");
  const sdk = new PipedreamClient({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    projectId: config.projectId,
    projectEnvironment: normalizePipedreamProjectEnvironment(config.environment),
  });
  const coalesceRead = createReadCoalescer();
  const guardedGmail = createGuardedPipedreamGmailRequest({ projectId: config.projectId,
    environment: normalizePipedreamProjectEnvironment(config.environment), getAccessToken: () => sdk.rawAccessToken });
  const boundedFinanceAction = createBoundedFinanceAction({ projectId: config.projectId,
    environment: normalizePipedreamProjectEnvironment(config.environment), getAccessToken: () => sdk.rawAccessToken });
  const boundedManagedAction = createBoundedManagedAction({ projectId: config.projectId,
    environment: normalizePipedreamProjectEnvironment(config.environment), getAccessToken: () => sdk.rawAccessToken });
  const readDriveFile = createDriveContentReader({ projectId: config.projectId,
    environment: normalizePipedreamProjectEnvironment(config.environment), getAccessToken: () => sdk.rawAccessToken });
  const boundedGmailLabels = createBoundedPipedreamLabels({ projectId: config.projectId,
    environment: normalizePipedreamProjectEnvironment(config.environment), getAccessToken: () => sdk.rawAccessToken });
  const boundedGmailGet = createBoundedPipedreamGet({ projectId: config.projectId,
    environment: normalizePipedreamProjectEnvironment(config.environment), getAccessToken: () => sdk.rawAccessToken });


  return {
    async boundedFinanceAction(input, signal) {
      assertLegacyInput(input);
      return boundedFinanceAction(input, signal);
    },
    async boundedManagedAction(input, signal) {
      assertLegacyInput(input);
      return boundedManagedAction(input, signal);
    },
    async readDriveFile(input) {
      assertLegacyInput(input);
      return readDriveFile(input);
    },
    async boundedGmailLabels(input, signal, beforeSend) {
      assertLegacyInput(input);
      return boundedGmailLabels(input, signal, beforeSend);
    },
    async boundedGmailGet(input, signal, beforeSend) {
      assertLegacyInput(input);
      return boundedGmailGet(input, signal, beforeSend);
    },
    async createConnectToken(externalUserId: string, redirects) {
      const response = await sdk.tokens.create(
        { externalUserId, ...redirects },
        executionOptions(API_TIMEOUT_SECONDS),
      );
      // The SDK exposes connectLinkUrl on the response but the published
      // typings don't include it yet, hence the cast. If it's ever missing
      // (SDK regression, API change), fail loudly here -- the previous
      // fabricated fallback URL was a guess and silently sent users to a
      // broken OAuth page.
      const connectLinkUrl = (response as { connectLinkUrl?: string }).connectLinkUrl;
      if (!connectLinkUrl) {
        throw new Error(
          "Pipedream SDK did not return connectLinkUrl on tokens.create response. " +
          "This usually means the @pipedream/sdk version changed; check the SDK changelog.",
        );
      }
      return {
        token: response.token,
        expiresAt:
          response.expiresAt instanceof Date
            ? response.expiresAt.toISOString()
            : String(response.expiresAt),
        connectLinkUrl,
      };
    },

    getOAuthUrl(connectLinkUrl: string, app: string) {
      // Pipedream's connectLinkUrl currently includes a `?token=...` query
      // string, but the SDK doesn't guarantee that shape -- a future version
      // could return a bare URL or one ending in a fragment. Pick the right
      // separator instead of assuming `&`. Anything past `#` is dropped from
      // the query, so refuse to append after a fragment rather than producing
      // a malformed URL.
      const hashIdx = connectLinkUrl.indexOf("#");
      if (hashIdx !== -1) {
        throw new Error("Pipedream connectLinkUrl unexpectedly contains a fragment; cannot append app param");
      }
      const separator = connectLinkUrl.includes("?") ? "&" : "?";
      return `${connectLinkUrl}${separator}app=${encodeURIComponent(app)}`;
    },

    async callAction(opts, beforeSend, parentSignal) {
      assertLegacyAccountId(opts.accountId);
      if (beforeSend) return guardedGmail(opts, "POST", beforeSend, parentSignal);
      const result = await sdk.proxy.post(
        {
          url: opts.url,
          externalUserId: opts.externalUserId,
          accountId: opts.accountId,
          body: opts.body,
          headers: opts.headers,
        },
        executionOptions(API_TIMEOUT_SECONDS, parentSignal),
      );
      return result;
    },

    async discoverActions(appSlug: string) {
      const page = await sdk.actions.list(
        { app: appSlug },
        { timeoutInSeconds: API_TIMEOUT_SECONDS, abortSignal: AbortSignal.timeout(30_000), maxRetries: 0 },
      );
      const items = await collectPipedreamPages(page);
      return items.map((c) => ({
        key: c.key,
        name: c.name,
        description: c.description,
      }));
    },

    async runAction(opts) {
      assertLegacyAuthProvision(opts.configuredProps);
      for (const prop of Object.values(opts.configuredProps)) assertLegacyAuthProvision(prop);
      const response = await sdk.actions.run(
        {
          id: opts.componentKey,
          externalUserId: opts.externalUserId,
          configuredProps: opts.configuredProps,
        },
        executionOptions(ACTION_TIMEOUT_SECONDS),
      );
      const body = (response as any).body ?? response;
      return {
        exports: body.exports,
        ret: body.ret,
      };
    },

    async proxyGet(opts, beforeSend, parentSignal) {
      assertLegacyAccountId(opts.accountId);
      if (beforeSend) return guardedGmail(opts, "GET", beforeSend, parentSignal);
      const read = () => (sdk.proxy as any).get(
        {
          url: opts.url,
          externalUserId: opts.externalUserId,
          accountId: opts.accountId,
          params: opts.params,
          headers: opts.headers,
        },
        executionOptions(API_TIMEOUT_SECONDS, parentSignal),
      );
      return parentSignal ? read() : coalesceRead(proxyReadKey(opts), read);
    },

    async proxyPost(opts, beforeSend, parentSignal) {
      assertLegacyAccountId(opts.accountId);
      if (beforeSend) return guardedGmail(opts, "POST", beforeSend, parentSignal);
      const result = await (sdk.proxy as any).post(
        {
          url: opts.url,
          externalUserId: opts.externalUserId,
          accountId: opts.accountId,
          body: opts.body ?? {},
          headers: opts.headers,
        },
        executionOptions(API_TIMEOUT_SECONDS, parentSignal),
      );
      return result;
    },

    async proxyPut(opts, beforeSend, parentSignal) {
      assertLegacyAccountId(opts.accountId);
      if (beforeSend) return guardedGmail(opts, "PUT", beforeSend, parentSignal);
      const result = await (sdk.proxy as any).put(
        {
          url: opts.url,
          externalUserId: opts.externalUserId,
          accountId: opts.accountId,
          body: opts.body ?? {},
          headers: opts.headers,
        },
        executionOptions(API_TIMEOUT_SECONDS, parentSignal),
      );
      return result;
    },

    async proxyPatch(opts, beforeSend, parentSignal) {
      assertLegacyAccountId(opts.accountId);
      if (beforeSend) return guardedGmail(opts, "PATCH", beforeSend, parentSignal);
      const result = await (sdk.proxy as any).patch(
        {
          url: opts.url,
          externalUserId: opts.externalUserId,
          accountId: opts.accountId,
          body: opts.body ?? {},
          headers: opts.headers,
        },
        executionOptions(API_TIMEOUT_SECONDS, parentSignal),
      );
      return result;
    },

    async proxyDelete(opts, beforeSend, parentSignal) {
      assertLegacyAccountId(opts.accountId);
      if (beforeSend) return guardedGmail(opts, "DELETE", beforeSend, parentSignal);
      // Pipedream's ProxyDeleteRequest accepts URL + query params (no body),
      // matching standard REST DELETE semantics. If a target API needs a
      // DELETE-with-body (rare; e.g. some Elasticsearch endpoints), use
      // proxyPost with method override -- but none of our registered actions
      // need that today.
      const result = await (sdk.proxy as any).delete(
        {
          url: opts.url,
          externalUserId: opts.externalUserId,
          accountId: opts.accountId,
          params: opts.params,
          headers: opts.headers,
        },
        executionOptions(API_TIMEOUT_SECONDS, parentSignal),
      );
      return result;
    },

    async revokeAccount(accountId: string) {
      assertLegacyAccountId(accountId);
      await sdk.accounts.delete(accountId, {
        timeoutInSeconds: API_TIMEOUT_SECONDS,
      });
    },

    async getAppInfo(slug: string) {
      try {
        const result = await sdk.apps.list(
          { q: slug, limit: 1, sortKey: "featured_weight", sortDirection: "desc" } as any,
          { timeoutInSeconds: API_TIMEOUT_SECONDS },
        );
        const items = (result as any)?.data ?? [];
        const match = items.find((a: any) => (a.nameSlug ?? a.name_slug) === slug);
        if (!match) return null;
        return {
          name: match.name ?? slug,
          imgSrc: match.imgSrc ?? match.img_src ?? "",
          description: match.description ?? undefined,
        };
      } catch (err) {
        console.error("[pipedream] getAppInfo failed for", slug, ":", err instanceof Error ? err.message : err);
        return null;
      }
    },

    async inspectAccount(accountId) {
      assertLegacyAccountId(accountId);
      if (!/^apn_[A-Za-z0-9_-]{1,240}$/.test(accountId)) throw new Error("Integration unavailable");
      const account = await sdk.accounts.retrieve(accountId, { includeCredentials: false }, executionOptions(API_TIMEOUT_SECONDS));
      const email = typeof account.name === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.name) && account.name.length <= 320 ? account.name : undefined;
      return { id: account.id, externalUserId: account.externalId, app: account.app?.nameSlug,
        healthy: account.healthy === true, dead: account.dead === true, ...(email ? { email } : {}) };
    },

    async listAccounts(externalUserId: string) {
      const result = await sdk.accounts.list(
        { externalUserId, includeCredentials: false },
        { timeoutInSeconds: API_TIMEOUT_SECONDS, abortSignal: AbortSignal.timeout(30_000), maxRetries: 0 },
      );
      const accounts = await collectPipedreamPages(result);
      return accounts.map((a: any) => {
        const app = a.app;
        const appSlug = typeof app === "string" ? app
          : app?.nameSlug ?? app?.name_slug ?? app?.slug ?? String(app ?? "");
        return {
          id: a.id,
          app: appSlug,
          email: a.email ?? a.display_name ?? undefined,
        };
      });
    },
  };
}

/** Direct integrations can boot without a Pipedream project. */
export function createUnavailablePipedreamClient(): PipedreamConnectClient {
  const unavailable = () => { throw new Error("Integration service unavailable"); };
  return {
    createConnectToken: unavailable, getOAuthUrl: unavailable, callAction: unavailable,
    runAction: unavailable, proxyGet: unavailable, proxyPost: unavailable,
    proxyPut: unavailable, proxyPatch: unavailable, proxyDelete: unavailable, revokeAccount: unavailable,
    discoverActions: async () => [], listAccounts: async () => [], getAppInfo: async () => null,
  };
}
