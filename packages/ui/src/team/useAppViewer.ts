import { useCallback, useEffect, useRef, useState } from "react";
import type { AppViewer } from "@matrix-os/contracts";
import { TeamClientError, type TeamClient } from "./team-client.js";

/** The server's refusal of an access request for an app the member can already open (409). */
export const ALREADY_HAS_ACCESS_MESSAGE = "You already have access";

export type AppViewerState = AppViewer | "loading" | "failed";

/**
 * The viewer card's state for one app ref (spec 2789 R-22, L9.2), shared by every renderer.
 * `request` asks the owner for access. When the server answers that the member already has access
 * (the owner turned sharing back on after the card loaded), the card is read again, so it shows
 * Open instead of a failed request.
 */
export function useAppViewer(client: Pick<TeamClient, "apps">, appRef: string): {
  viewer: AppViewerState;
  request(message: string): Promise<boolean>;
} {
  const [viewer, setViewer] = useState<AppViewerState>("loading");
  /** Bumped per app ref, so an answer for an earlier one is dropped. */
  const visit = useRef(0);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- per-visit authorization read for one app ref; stale responses are dropped.
  useEffect(() => {
    const mine = ++visit.current;
    client.apps.viewer(appRef)
      .then((value) => { if (mine === visit.current) setViewer(value); })
      .catch((error: unknown) => {
        console.warn("[team] app viewer unavailable", error instanceof Error ? error.name : "UnknownError");
        if (mine === visit.current) setViewer("failed");
      });
    return () => { visit.current += 1; };
  }, [appRef, client]);

  const request = useCallback(async (message: string): Promise<boolean> => {
    const mine = visit.current;
    try {
      await client.apps.accessRequests.create(appRef, { level: "use", ...(message ? { message } : {}) });
      return true;
    } catch (error: unknown) {
      console.warn("[team] access request failed", error instanceof Error ? error.name : "UnknownError");
      if (!(error instanceof TeamClientError) || error.safeMessage !== ALREADY_HAS_ACCESS_MESSAGE) return false;
    }
    try {
      const current = await client.apps.viewer(appRef);
      if (mine !== visit.current) return false;
      setViewer(current);
      return current.state === "open";
    } catch (error: unknown) {
      console.warn("[team] app viewer unavailable", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }, [appRef, client]);

  return { viewer, request };
}
