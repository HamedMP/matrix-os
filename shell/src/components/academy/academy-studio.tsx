"use client";

import { ACADEMY_FLAG, ACADEMY_TEAMS_FLAG, ACADEMY_WORKSHOPS_FLAG, ACADEMY_TITLE, AcademySurface } from "@matrix-os/ui/academy";
import { SectionWindow } from "@/components/studio-sections/SectionWindow";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { useShellAuthIdentity } from "@/lib/shell-auth-identity";

/** Academy on the Web hosts; the Team and Workshops tabs follow `studio_v2_academy_teams` and `studio_v2_academy_workshops`. */
export function WebAcademySurface() {
  const isFlagOn = useShellFlagLookup();
  const organization = useCollaborationOrganization();
  const { isLoaded, userId } = useShellAuthIdentity();
  const orgId = isLoaded && userId && organization.status === "member" ? organization.organizationId : null;
  const client = getShellMatrixClient();
  return <AcademySurface gateway={client} platform={client} orgId={orgId} accountId={userId} teams={isFlagOn(ACADEMY_TEAMS_FLAG)} workshops={isFlagOn(ACADEMY_WORKSHOPS_FLAG)} />;
}

/** The `__academy__` window in Web Desktop and Web Canvas (Figma 86.1). */
export function AcademyWindow() {
  return <SectionWindow flag={ACADEMY_FLAG} title={ACADEMY_TITLE}><WebAcademySurface /></SectionWindow>;
}
