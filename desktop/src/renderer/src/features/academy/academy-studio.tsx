import { ACADEMY_TEAMS_FLAG, ACADEMY_WORKSHOPS_FLAG, AcademySurface, registerAcademyStudio, setAcademyGateway } from "@matrix-os/ui/academy";
import type { StudioHost } from "@matrix-os/ui/studio";
import { matrixClientFor } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

/** Academy on Electron Desktop; the Team and Workshops tabs follow `studio_v2_academy_teams` and `studio_v2_academy_workshops`. */
export function DesktopAcademySurface() {
  const isFlagOn = useDesktopFlagLookup();
  const api = useConnection((state) => state.api);
  const accountId = useConnection((state) => state.userId);
  // The active organization only while the person is a member of it (WS-11); personal context hides Team.
  const orgId = useConnection((state) => (state.organizationStatus === "member" ? state.organizationId : null));
  const client = api ? matrixClientFor(api) : null;
  return <AcademySurface gateway={client} platform={client} orgId={orgId} accountId={accountId} teams={isFlagOn(ACADEMY_TEAMS_FLAG)} workshops={isFlagOn(ACADEMY_WORKSHOPS_FLAG)} />;
}

/** Registers Academy with Electron Desktop's Studio host (spec 2796 §15). */
export function registerAcademyDesktopStudio(host: StudioHost): () => void {
  // Academy follows the signed-in computer: rebound on sign-in, sign-out and computer switch.
  const bind = (api: ReturnType<typeof useConnection.getState>["api"]) => setAcademyGateway(api ? matrixClientFor(api) : null);
  bind(useConnection.getState().api);
  const stop = useConnection.subscribe((state, previous) => { if (state.api !== previous.api) bind(state.api); });
  const undo = registerAcademyStudio(host, DesktopAcademySurface);
  return () => { stop(); undo(); };
}
