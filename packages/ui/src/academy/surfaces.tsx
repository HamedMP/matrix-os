import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import type { SettingsPageProps } from "../settings/registry.js";
import { AcademyApp } from "./AcademyApp.js";
import { AcademySettingsPanel } from "./AcademySettingsPanel.js";
import type { AcademyGateway } from "@matrix-os/client";
import { academyClient, academyClientEpoch, academyHost, academyOrgClient, academyWorkshopClient, setAcademyGateway } from "./default-client.js";

/**
 * The `__academy__` surface on every host. `teams` and `workshops` come from the host's
 * `studio_v2_academy_teams` / `studio_v2_academy_workshops` lookups; `gateway` is the host's Matrix client for
 * the computer. The fixture org stands in until WS-11's org context reaches Academy.
 */
export function AcademySurface({ gateway = null, teams = false, workshops = false }: { gateway?: AcademyGateway | null; teams?: boolean; workshops?: boolean }) {
  // Idempotent: binds the host's client for this computer before any child loads through it.
  if (gateway) setAcademyGateway(gateway);
  const host = academyHost();
  return (
    <AcademyApp key={academyClientEpoch()} client={academyClient()} orgClient={teams ? academyOrgClient() : null} orgId={teams ? "org-fixture" : null}
      workshopClient={workshops ? academyWorkshopClient() : null} computerId={STUDIO_LOCAL_COMPUTER_ID}
      onOpenSettings={host ? () => host.openSettings("academy") : undefined} />
  );
}

/** Settings › Academy. */
export function AcademySettingsPage(_props: SettingsPageProps) {
  return <AcademySettingsPanel client={academyClient()} />;
}
