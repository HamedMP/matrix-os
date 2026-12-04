import { APP_OS_CALL_PATH, APP_OS_HOST_TIMEOUT_MS, APP_OS_PROMPT_TIMEOUT_MS, APP_OS_SOCKET_PATH, MAX_APP_OS_CALL_REPLY_BYTES } from "@matrix-os/contracts/app-os";
import { createAppGrantsClient, createAppOsHost, createApprovalQueue, readAppOsBinding, type AppOsHostOptions, type AppPermissionAsk } from "@matrix-os/ui/app-os-host";
import { readBoundedJson } from "@/components/app-capability-request";
import { createAppOsFrameBridge } from "./app-os-frame";
import { getGatewayUrl } from "./gateway";
import { getWebSocketQueryToken } from "./websocket-auth";

const REQUEST_TIMEOUT_MS = 10_000;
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
/** The page has one prompt host. A newer one takes over. */
let listener: (() => void) | null = null;
function show(next: AppPermissionPromptState | null): void {
  prompt = next;
  listener?.();
}
export function readAppPermissionPrompt(): AppPermissionPromptState | null { return prompt; }
export function subscribeAppPermissionPrompt(next: () => void): () => void {
  listener = next;
  return () => { if (listener === next) listener = null; };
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

/** How this page reaches the gateway. Cookies authenticate calls, and a short-lived token the socket. */
export function shellAppOsTransport(app: string, gatewayUrl = getGatewayUrl(), getWsToken = getWebSocketQueryToken): Pick<AppOsHostOptions, "post" | "openSocket"> {
  return {
    async post(body, signal) {
      const response = await fetch(`${gatewayUrl}${APP_OS_CALL_PATH}`, {
        method: "POST", headers: { "content-type": "application/json" }, body, redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(APP_OS_HOST_TIMEOUT_MS)]),
      });
      return { status: response.status, ...(response.status === 200 ? { reply: await readBoundedJson(response, MAX_APP_OS_CALL_REPLY_BYTES) } : {}) };
    },
    async openSocket(installation, signal) {
      const token = await getWsToken();
      signal.throwIfAborted();
      const url = new URL(`${gatewayUrl.replace(/^http/, "ws")}${APP_OS_SOCKET_PATH}`);
      url.searchParams.set("app", app);
      url.searchParams.set("installation", installation);
      if (token) url.searchParams.set("token", token);
      return new WebSocket(url);
    },
  };
}

/** The App OS side of one app viewer on Web Canvas, Web Desktop and Web Mobile. */
export function createShellAppOsBridge(onReplaced: () => void) {
  return createAppOsFrameBridge({
    onReplaced,
    readBinding: (slug) => readAppOsBinding({ app: slug, post: shellAppOsTransport(slug).post }),
    forgetViewer: (id) => approvals.forgetViewer(id),
    createHost: ({ app, viewerId, documentId, binding, onUnbound }) => createAppOsHost({
      app, viewerId, documentId, binding, onUnbound, approvals, ...shellAppOsTransport(app),
    }),
  });
}
