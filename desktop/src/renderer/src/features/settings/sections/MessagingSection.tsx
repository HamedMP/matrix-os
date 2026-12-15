import { WhatsAppSettingsPanel } from "@matrix-os/ui";
import { ChatAppsPanel, type MessagingBridgeFetch, type MessagingBridgeSubscribe } from "@matrix-os/ui/messaging";
import { WHATSAPP_SETTINGS_PATH } from "@matrix-os/contracts";
import { useConnection } from "../../../stores/connection";
import { invoke } from "../../../lib/operator";
import { buildGatewayUrl } from "../../../lib/api";
import { getKernelSocket } from "../../../lib/kernel-wiring";
import { RUNTIME_RECONNECTED_EVENT } from "../../../lib/runtime-compatibility";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "../../../../../shared/request-session";
import { useSyncExternalStore } from "react";

// The trusted core injects the gateway Authorization header at the network
// layer for the active gateway origin, exactly as it does for the api client.
const subscribeOwnerEvents: MessagingBridgeSubscribe = (listener) => {
  const socket = getKernelSocket();
  if (!socket) return null;
  try {
    return socket.subscribe(listener);
  } catch (error: unknown) {
    console.warn("[messaging] Owner events unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
};

// Live state of the owner socket, so the shared panel polls while it is down
// and refreshes once it reconnects.
const subscribeKernelState = (onChange: () => void) => {
  const socket = getKernelSocket();
  if (!socket) return () => {};
  try {
    return socket.onStateChange(onChange);
  } catch (error: unknown) {
    console.warn("[messaging] Owner socket state unavailable", error instanceof Error ? error.name : "UnknownError");
    return () => {};
  }
};
const kernelConnected = () => getKernelSocket()?.state === "connected";

// Kernel socket opens (any instance), so a reconnect too short to render as disconnected still refreshes.
let kernelOpens = 0;
if (typeof window !== "undefined") window.addEventListener(RUNTIME_RECONNECTED_EVENT, () => { kernelOpens += 1; });
const subscribeKernelOpens = (onChange: () => void) => {
  window.addEventListener(RUNTIME_RECONNECTED_EVENT, onChange);
  return () => window.removeEventListener(RUNTIME_RECONNECTED_EVENT, onChange);
};
const kernelOpenCount = () => kernelOpens;

export default function MessagingSection() {
  const connected = useSyncExternalStore(subscribeKernelState, kernelConnected, kernelConnected);
  const connectionEpoch = useSyncExternalStore(subscribeKernelOpens, kernelOpenCount, kernelOpenCount);
  const api = useConnection((s) => s.api);
  const userId = useConnection((s) => s.userId);
  const generation = useConnection((s) => s.authGeneration);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const platformOrigin = useConnection((s) => s.platformHost) || null;
  const scope = JSON.stringify([userId, generation, platformOrigin]);
  const allowDevelopmentOrigin = import.meta.env.DEV;
  const open = async (url: string) => {
    await invoke("shell:open-external", { url });
  };
  // The session fence makes the trusted core cancel a request that dispatches after an account or computer switch.
  const requestSession = desktopRequestSessionKey({ authGeneration: generation, runtimeSlot });
  const bridgeFetch: MessagingBridgeFetch | null = api
    ? (path, init) => {
        const headers = new Headers(init.headers);
        headers.set(DESKTOP_REQUEST_SESSION_HEADER, requestSession);
        return fetch(buildGatewayUrl(api.baseUrl, path, runtimeSlot), { ...init, headers, redirect: "error" });
      }
    : null;
  return (
    <>
      <h2 className="text-xl font-semibold">Messaging</h2>
      <p className="mb-6 mt-2 text-sm text-muted-foreground">
        Your own Matrix, in the apps you already use.
      </p>
      <WhatsAppSettingsPanel
        platformOrigin={platformOrigin}
        allowDevelopmentOrigin={allowDevelopmentOrigin}
        key={String(Boolean(api))}
        scope={scope}
        load={async () => {
          if (!api) throw new Error("Connection unavailable");
          return api.get(WHATSAPP_SETTINGS_PATH, { maxBytes: 4096 });
        }}
        onOpen={open}
      />
      <ChatAppsPanel
        scope={JSON.stringify([userId, generation, platformOrigin, runtimeSlot])}
        fetch={bridgeFetch}
        subscribe={subscribeOwnerEvents}
        connected={connected}
        connectionEpoch={connectionEpoch}
        onOpenExternal={open}
      />
    </>
  );
}
