import { ACADEMY_TEAMS_FLAG, AcademySurface, registerAcademyStudio } from "@matrix-os/ui/academy";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

/** Academy on Electron Desktop; the Team tab follows `studio_v2_academy_teams`. */
function DesktopAcademySurface() {
  const isFlagOn = useDesktopFlagLookup();
  return <AcademySurface teams={isFlagOn(ACADEMY_TEAMS_FLAG)} />;
}

/** Registers Academy with Electron Desktop's Studio host (spec 2796 §15). */
export function registerAcademyDesktopStudio(host: StudioHost): () => void {
  return registerAcademyStudio(host, DesktopAcademySurface);
}
