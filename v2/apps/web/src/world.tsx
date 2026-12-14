import type { MatrixClient, WorldSnapshot } from "@mos/client";
import { createContext, use, useSyncExternalStore, type ReactNode } from "react";

const ClientContext = createContext<MatrixClient | null>(null);

export const ClientProvider = ({ client, children }: { client: MatrixClient; children: ReactNode }) => (
  <ClientContext value={client}>{children}</ClientContext>
);

export const useWorld = (): WorldSnapshot => {
  const client = use(ClientContext);
  if (!client) throw new Error("useWorld needs a ClientProvider");
  return useSyncExternalStore(client.subscribe, client.snapshot);
};
