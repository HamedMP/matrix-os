import type { MatrixClient, WorldSnapshot } from "@mos/client";
import { createContext, use, useSyncExternalStore, type ReactNode } from "react";

const ClientContext = createContext<MatrixClient | null>(null);

export const ClientProvider = ({ client, children }: { client: MatrixClient; children: ReactNode }) => (
  <ClientContext value={client}>{children}</ClientContext>
);

const useClient = () => {
  const client = use(ClientContext);
  if (!client) throw new Error("Matrix screens need a ClientProvider");
  return client;
};

export const useWorld = (): WorldSnapshot => {
  const client = useClient();
  return useSyncExternalStore(client.subscribe, client.snapshot);
};

export const useDispatch = () => useClient().dispatch;

export const useTerminals = () => useClient().terminals;

export const useApps = () => useClient().apps;
