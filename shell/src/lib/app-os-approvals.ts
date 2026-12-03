import { APP_OS_PROMPT_TIMEOUT_MS } from "@matrix-os/contracts/app-os";
import { createAppGrantsClient, createApprovalQueue, type AppPermissionAsk } from "@matrix-os/ui/app-os";
import { readBoundedJson } from "@/components/app-capability-request";
import { createAppOsFrameBridge } from "./app-os-frame";
import { createAppOsHost, readAppOsBinding } from "./app-os-host";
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

/** The App OS side of one app viewer on Web Canvas, Web Desktop and Web Mobile. */
export function createShellAppOsBridge(onReplaced: () => void) {
  return createAppOsFrameBridge({
    onReplaced,
    readBinding: (app) => readAppOsBinding({ app, gatewayUrl: getGatewayUrl() }),
    forgetViewer: (id) => approvals.forgetViewer(id),
    createHost: ({ app, viewerId, documentId, binding }) => createAppOsHost({
      app, viewerId, documentId, binding, approvals, gatewayUrl: getGatewayUrl(), getWsToken: getWebSocketQueryToken,
    }),
  });
}
