import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import type { SettingsPageProps } from "../settings/registry.js";
import { AcademyApp } from "./AcademyApp.js";
import { AcademySettingsPanel } from "./AcademySettingsPanel.js";
import { academyClient, academyOrgClient } from "./default-client.js";

/**
 * The `__academy__` surface on every host. `teams` comes from the host's `studio_v2_academy_teams` lookup;
 * the fixture org stands in until WS-11's org context reaches Academy.
 */
export function AcademySurface({ teams = false }: { teams?: boolean }) {
  return <AcademyApp client={academyClient()} orgClient={teams ? academyOrgClient() : null} orgId={teams ? "org-fixture" : null} computerId={STUDIO_LOCAL_COMPUTER_ID} />;
}

/** Settings › Academy. */
export function AcademySettingsPage(_props: SettingsPageProps) {
  return <AcademySettingsPanel client={academyClient()} />;
}
