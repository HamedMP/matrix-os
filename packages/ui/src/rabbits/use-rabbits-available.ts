import { useEffect, useState } from "react";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";

export type RabbitsAvailability = "checking" | "on" | "off";

/**
 * swarm-stub: client.flags.get("studio_v2_rabbits") from WS-2. Until the flag
 * snapshot reaches renderers, the gateway's own gate is the source: a
 * 503 `unavailable` (or any) failure hides the Rabbits entry points.
 */
export function useRabbitsAvailable(client: RabbitsClient): RabbitsAvailability {
  const [availability, setAvailability] = useState<RabbitsAvailability>("checking");
  useEffect(() => {
    const controller = new AbortController();
    client.list({ default: true, limit: 1 }, controller.signal).then(
      () => { if (!controller.signal.aborted) setAvailability("on"); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (!(error instanceof RabbitsClientError) || error.code !== "unavailable") {
          console.warn("[rabbits] availability check failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
        }
        setAvailability("off");
      },
    );
    return () => controller.abort();
  }, [client]);
  return availability;
}
