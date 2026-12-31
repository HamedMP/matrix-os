import { LiveControlSettingsConflict, LiveControlSettingsPanel, type LiveControlSettingsClient } from "@matrix-os/ui/live-control";
import { useMemo } from "react";
import { useConnection } from "../../../stores/connection";
import { SettingsSectionHeader } from "./section-kit";

const REQUEST_TIMEOUT_MS = 10_000;

/** Settings · Live Control on Electron Desktop: the shared panel over the selected computer's settings route. */
export default function LiveControlSection() {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const client = useMemo<LiveControlSettingsClient | null>(() => {
    if (!api) return null;
    const url = `${api.baseUrl.replace(/\/+$/, "")}/api/live-control/settings`;
    const request = async (init: RequestInit, signal: AbortSignal) => {
      const response = await api.fetchGateway(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
      if (response.status === 409) throw new LiveControlSettingsConflict();
      if (!response.ok) throw new Error("Live Control settings unavailable");
      return response.json() as Promise<unknown>;
    };
    return {
      load: (signal) => request({ method: "GET" }, signal),
      save: (settings, signal) => request({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) }, signal),
    };
  }, [api]);
  return <>
    <SettingsSectionHeader title="Live Control" description="How Matrix behaves when it operates the screen for you." />
    {client ? <LiveControlSettingsPanel key={`${runtimeSlot}:${authGeneration}`} client={client} /> : null}
  </>;
}
