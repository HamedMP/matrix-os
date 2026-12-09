import { ACADEMY_TEAMS_FLAG, ACADEMY_WORKSHOPS_FLAG, AcademySurface, registerAcademyStudio } from "@matrix-os/ui/academy";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

/** Academy on Electron Desktop; the Team and Workshops tabs follow `studio_v2_academy_teams` and `studio_v2_academy_workshops`. */
function DesktopAcademySurface() {
  const isFlagOn = useDesktopFlagLookup();
  return <AcademySurface teams={isFlagOn(ACADEMY_TEAMS_FLAG)} workshops={isFlagOn(ACADEMY_WORKSHOPS_FLAG)} />;
}

/** Registers Academy with Electron Desktop's Studio host (spec 2796 §15). */
export function registerAcademyDesktopStudio(host: StudioHost): () => void {
  return registerAcademyStudio(host, DesktopAcademySurface);
}
