import { useMemo } from "react";
import { academyOrgClientFrom, type AcademyGateway, type AcademyOrgGateway } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import type { SettingsPageProps } from "../settings/registry.js";
import { AcademyApp } from "./AcademyApp.js";
import { AcademySettingsPanel } from "./AcademySettingsPanel.js";
import { academyClient, academyClientEpoch, academyHost, academyWorkshopClient, setAcademyGateway } from "./default-client.js";

export interface AcademySurfaceProps {
  /** The host's Matrix client for the computer (personal Academy, `academy.*`). */
  gateway?: AcademyGateway | null;
  /** The host's Matrix client for platform calls (Academy for teams, `academy.org.*`). */
  platform?: AcademyOrgGateway | null;
  /** The active organization, only while the person is a member of it; null in personal context. */
  orgId?: string | null;
  /** The signed-in account, so a switch of account remounts the team view too. */
  accountId?: string | null;
  /** `studio_v2_academy_teams`. */
  teams?: boolean;
  /** `studio_v2_academy_workshops`. */
  workshops?: boolean;
}

/**
 * The `__academy__` surface on every host. The Team tab exists only with the teams flag, a platform client and
 * an active organization; the platform still checks org-admin access on every call.
 */
export function AcademySurface({ gateway = null, platform = null, orgId = null, accountId = null, teams = false, workshops = false }: AcademySurfaceProps) {
  // Idempotent: binds the host's client for this computer before any child loads through it.
  if (gateway) setAcademyGateway(gateway);
  const orgClient = useMemo(() => (platform ? academyOrgClientFrom(platform) : null), [platform]);
  const host = academyHost();
  const teamsOn = teams && orgClient !== null && orgId !== null;
  return (
    <AcademyApp key={academyClientEpoch()} client={academyClient()} orgClient={teamsOn ? orgClient : null} orgId={teamsOn ? orgId : null}
      orgScope={teamsOn ? `${accountId ?? ""}:${orgId}` : null}
      workshopClient={workshops ? academyWorkshopClient() : null} computerId={STUDIO_LOCAL_COMPUTER_ID}
      onOpenSettings={host ? () => host.openSettings("academy") : undefined} />
  );
}

/** Settings › Academy. */
export function AcademySettingsPage(_props: SettingsPageProps) {
  return <AcademySettingsPanel client={academyClient()} />;
}
