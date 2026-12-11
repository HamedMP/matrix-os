import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { isRabbitTemplateBrowserBindingPath } from "@matrix-os/contracts/public-api";
import {
  createMatrixClient, createRabbitTemplateTransferClient, DEFAULT_CALL_TIMEOUT_MS, MatrixClientError,
  type ComputerClient, type RabbitTemplateTransferClient,
} from "@matrix-os/client";
import type { SettingsSession } from "../components/settings/sections/chat-defaults-session";
import { resolveHostedSettingsComputer } from "../components/settings/sections/hosted-settings-gateway";

interface ShellRabbitTemplateBinding {
  gatewayUrl: string;
  ownerId: string;
  session: SettingsSession;
  signal: AbortSignal;
  isCurrent(): boolean;
}

interface ShellRabbitTemplateClients {
  transfer: RabbitTemplateTransferClient;
  rabbits: ComputerClient["rabbits"];
  runtimeSlot: string;
  readonly machineId: string;
}

/** Once verified, the transfer and pinned Hatch client share one explicit host, owner and slot. */
export async function createShellRabbitTemplateTransferClient({
  gatewayUrl, ownerId, session, signal, isCurrent,
}: ShellRabbitTemplateBinding): Promise<ShellRabbitTemplateClients> {
  const origin = window.location.origin;
  const documentGateway = new URL(gatewayUrl, origin);
  if (documentGateway.origin !== origin || documentGateway.username || documentGateway.password || documentGateway.search || documentGateway.hash) {
    throw new MatrixClientError("unavailable");
  }
  const declared = /^\/vm\/([a-z0-9-]+)(?:\/~runtime\/([a-z0-9-]+))?\/?$/.exec(documentGateway.pathname);
  if (!declared && documentGateway.pathname !== "/") throw new MatrixClientError("unavailable");
  const assertCurrent = (callSignal: AbortSignal) => {
    callSignal.throwIfAborted();
    if (!session.isCurrent() || !isCurrent()) throw new MatrixClientError("unauthorized");
  };
  assertCurrent(signal);
  // The initial read discovers the computer serving this document. The bearer-only check below establishes authority.
  const selected = await resolveHostedSettingsComputer(documentGateway.href.replace(/\/$/, ""), signal);
  assertCurrent(signal);
  const explicit = new URL(selected.gatewayUrl);
  if (!selected.machineId || (declared && (
    !explicit.pathname.startsWith(`/vm/${declared[1]}/~runtime/`) || (declared[2] && declared[2] !== selected.runtimeSlot)
  ))) {
    throw new MatrixClientError("unavailable");
  }
  const targetHeader = encodeChatExpectedTargetHeader({ ownerId, machineId: selected.machineId, runtimeSlot: selected.runtimeSlot });
  const boundFetch: typeof fetch = async (input, init) => {
    if (typeof input !== "string") throw new MatrixClientError("invalid_request");
    const url = new URL(input);
    const method = init?.method ?? "GET";
    if (url.origin !== origin || url.username || url.password || url.hash
      || !url.pathname.startsWith(`${explicit.pathname}/`)
      || !isRabbitTemplateBrowserBindingPath(method, url.pathname.slice(explicit.pathname.length))) {
      throw new MatrixClientError("invalid_request");
    }
    const requestSignal = AbortSignal.any([signal, init?.signal ?? AbortSignal.timeout(DEFAULT_CALL_TIMEOUT_MS)]);
    assertCurrent(requestSignal);
    const token = await session.token();
    assertCurrent(requestSignal);
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    headers.set(CHAT_EXPECTED_TARGET_HEADER, targetHeader);
    const response = await fetch(url.href, { ...init, headers, credentials: "omit", redirect: "error", cache: "no-store", signal: requestSignal });
    try {
      assertCurrent(requestSignal);
      if (method === "GET" && url.pathname === `${explicit.pathname}/api/system/info`
        && response.headers.get(CHAT_EXPECTED_TARGET_HEADER) !== targetHeader) throw new MatrixClientError("denied");
    } catch (error: unknown) {
      void response.body?.cancel().catch((cause: unknown) => {
        console.warn("[rabbit-template] Could not close response", cause instanceof Error ? cause.name : typeof cause);
      });
      throw error;
    }
    return response;
  };
  const verified = await resolveHostedSettingsComputer(selected.gatewayUrl, signal, boundFetch);
  assertCurrent(signal);
  if (verified.gatewayUrl !== selected.gatewayUrl || verified.machineId !== selected.machineId) throw new MatrixClientError("unavailable");
  const matrix = createMatrixClient({ platformUrl: origin, gatewayUrl: selected.gatewayUrl, localSlot: selected.runtimeSlot,
    auth: { kind: "session" }, fetch: boundFetch });
  signal.addEventListener("abort", () => matrix.dispose(), { once: true });
  return {
    transfer: createRabbitTemplateTransferClient((path, init) => boundFetch(`${selected.gatewayUrl}${path}`, init)),
    rabbits: matrix.computer(selected.runtimeSlot).rabbits,
    runtimeSlot: selected.runtimeSlot,
    machineId: selected.machineId,
  };
}
