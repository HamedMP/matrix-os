import { ACADEMY_TEAMS_FLAG, ACADEMY_WORKSHOPS_FLAG, AcademySurface, registerAcademyStudio, setAcademyGateway } from "@matrix-os/ui/academy";
import type { StudioHost } from "@matrix-os/ui/studio";
import { matrixClientFor } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

/** Academy on Electron Desktop; the Team and Workshops tabs follow `studio_v2_academy_teams` and `studio_v2_academy_workshops`. */
function DesktopAcademySurface() {
  const isFlagOn = useDesktopFlagLookup();
  const api = useConnection((state) => state.api);
  return <AcademySurface gateway={api ? matrixClientFor(api) : null} teams={isFlagOn(ACADEMY_TEAMS_FLAG)} workshops={isFlagOn(ACADEMY_WORKSHOPS_FLAG)} />;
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
