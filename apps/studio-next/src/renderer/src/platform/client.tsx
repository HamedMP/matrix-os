import { createMatrixClient, type MatrixClient } from "@matrix-os/client";
import { createContext, useContext, type ReactNode } from "react";
import { devDeviceBearer } from "../../../shared/dev-auth";
import type { StudioHostBridge } from "../../../shared/host";

declare global {
  interface Window { studioHost?: StudioHostBridge }
}

export const host: StudioHostBridge | undefined = typeof window === "undefined" ? undefined : window.studioHost;

let bearer: Promise<string> | null = null;
/**
 * The bearer for every Matrix call. Electron: minted in main (preload bridge).
 * Web page (captures): dev-only device sign-in at the dev door, through this origin's proxy.
 */
export function currentBearer(): Promise<string> {
  if (!bearer) {
    if (host) bearer = host.bearer();
    else if (import.meta.env.DEV) bearer = devDeviceBearer("");
    else bearer = Promise.reject(new Error("sign-in is only wired for Electron and dev web builds"));
    // Forget a failed sign-in so the next call tries again; callers report it.
    const attempt = bearer;
    attempt.catch((error: unknown) => {
      if (bearer === attempt) bearer = null;
      console.warn("[studio] sign-in failed", error instanceof Error ? error.name : typeof error);
    });
  }
  return bearer;
}

/**
 * One client for the app. The renderer always calls its own origin: the Vite dev
 * server (web and Electron dev) or studio:// (packaged) forwards Matrix paths to the
 * door, which sends platform operations to the platform and the rest to the computer.
 */
export function createStudioClient(): MatrixClient {
  return createMatrixClient({
    platformUrl: "",
    gatewayUrl: "",
    localSlot: "primary",
    auth: { kind: "bearer", token: currentBearer },
    capabilities: { localTerminals: Boolean(host), embeds: true, routedBrowser: Boolean(host) },
  });
}

const ClientContext = createContext<MatrixClient | null>(null);

// One client for the window's lifetime. Disposing it on unmount broke StrictMode: React's
// dev double-mount disposed the client, and every later terminal attach failed "unavailable".
let appClient: MatrixClient | null = null;

export function ClientProvider({ children, client: injected }: { children: ReactNode; client?: MatrixClient }) {
  const client = injected ?? (appClient ??= createStudioClient());
  return <ClientContext.Provider value={client}>{children}</ClientContext.Provider>;
}

export function useClient(): MatrixClient {
  const client = useContext(ClientContext);
  if (!client) throw new Error("useClient() outside <ClientProvider>");
  return client;
}
