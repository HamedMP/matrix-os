import { AppIdentitySchema, appRuntimeSlugFromIdentity } from "@matrix-os/contracts";
import { APP_OS_PROMPT_TIMEOUT_MS } from "@matrix-os/contracts/app-os";
import { createAppGrantsClient, createApprovalQueue, type AppPermissionAsk } from "@matrix-os/ui/app-os";
import { readBoundedJson } from "@/components/app-capability-request";
import { appIdentityFromPath } from "@/components/app-viewer-helpers";
import { createAppOsFrameBridge } from "./app-os-frame";
import { createAppOsHost, readAppOsBinding } from "./app-os-host";
import { getGatewayUrl } from "./gateway";
import { getWebSocketQueryToken } from "./websocket-auth";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_APPS_REPLY_BYTES = 4 * 1024 * 1024;
const MAX_GRANTS_REPLY_BYTES = 256 * 1024;

export const appGrantsClient = createAppGrantsClient({
  async request(method, path, body) {
    const response = await fetch(`${getGatewayUrl()}${path}`, {
      method,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error("App permissions unavailable");
    return readBoundedJson(response, MAX_GRANTS_REPLY_BYTES);
  },
});

// ------------------------------------------------ the one visible prompt

export interface AppPermissionPromptState { request: Pick<AppPermissionAsk, "name" | "scope">; decide(allowed: boolean): void }
let prompt: AppPermissionPromptState | null = null;
const listeners = new Set<() => void>();
function show(next: AppPermissionPromptState | null): void {
  prompt = next;
  for (const listener of listeners) listener();
}
export function readAppPermissionPrompt(): AppPermissionPromptState | null { return prompt; }
export function subscribeAppPermissionPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** One queue for the page, so two windows of one app share a prompt. The queue asks one question at a time. */
const approvals = createApprovalQueue({
  ask: ({ name, scope, signal }) => new Promise((resolve) => {
    const state: AppPermissionPromptState = { request: { name, scope }, decide };
    function decide(allowed: boolean): void {
      if (prompt === state) show(null);
      resolve(allowed);
    }
    signal.addEventListener("abort", () => decide(false), { once: true });
    show(state);
  }),
  grant: (request) => appGrantsClient.grant(request),
  timeoutMs: APP_OS_PROMPT_TIMEOUT_MS,
});

// ------------------------------------------------ hosts

/** The installed name. Window titles are not used, because an app can choose the title it opens with. */
export async function installedAppName(app: string): Promise<string> {
  try {
    const response = await fetch(`${getGatewayUrl()}/api/apps`, { redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const rows: unknown = response.ok ? await readBoundedJson(response, MAX_APPS_REPLY_BYTES) : null;
    const slug = appRuntimeSlugFromIdentity(AppIdentitySchema.parse(app));
    const names = Array.isArray(rows) ? rows.flatMap((row: { name?: unknown; slug?: unknown; path?: unknown } | null) => {
      if (typeof row?.name !== "string") return [];
      const path = typeof row.path === "string" ? appIdentityFromPath(row.path.replace(/^\/files\//, "")) : null;
      return row.slug === slug || path === app ? [row.name] : [];
    }) : [];
    if (names.length === 1) return names[0]!;
  } catch (error: unknown) {
    console.warn("[app-os] app name unavailable", error instanceof Error ? error.name : "UnknownError");
  }
  return app;
}

/** The App OS side of one app viewer on Web Canvas, Web Desktop and Web Mobile. */
export function createShellAppOsBridge(onReplaced: () => void) {
  return createAppOsFrameBridge({
    onReplaced,
    readBinding: (app) => readAppOsBinding({ app, gatewayUrl: getGatewayUrl() }),
    forgetViewer: (id) => approvals.forgetViewer(id),
    createHost: ({ app, viewerId, documentId, binding }) => createAppOsHost({
      app, viewerId, documentId, binding, approvals, gatewayUrl: getGatewayUrl(), appName: () => installedAppName(app), getWsToken: getWebSocketQueryToken,
    }),
  });
}
