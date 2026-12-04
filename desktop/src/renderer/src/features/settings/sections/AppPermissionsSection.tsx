import { useMemo } from "react";
import { AppPermissionsPanel, createAppGrantsClient } from "@matrix-os/ui/app-os";
import { onEvent } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";
import { Card, Empty, SettingsSectionHeader } from "./section-kit";

export default function AppPermissionsSection() {
  const api = useConnection((s) => s.api);
  const platformHost = useConnection((s) => s.platformHost);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const authGeneration = useConnection((s) => s.authGeneration);
  const client = useMemo(() => {
    if (!api) return null;
    // A request made for one computer must never reach the next one.
    const session = api.forSession({ authGeneration, runtimeSlot });
    return {
      ...createAppGrantsClient({
        request: (method, path, body) => method === "GET" ? session.get(path) : method === "POST" ? session.post(path, body) : session.delete(path),
      }),
      // The main process asks the owner and saves the answer.
      onGranted: (listener: () => void) => onEvent("app:permission-granted", listener),
    };
  }, [api, authGeneration, runtimeSlot]);

  return (
    <>
      <SettingsSectionHeader title="App permissions" />
      {client ? (
        // Another computer or account starts empty, so its list never mixes with the previous one.
        <AppPermissionsPanel key={JSON.stringify([platformHost, runtimeSlot, authGeneration])} client={client} />
      ) : <Card><Empty text="App permissions are unavailable until you are connected." /></Card>}
    </>
  );
}
