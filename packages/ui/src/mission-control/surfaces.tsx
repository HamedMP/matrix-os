import type { SettingsPageProps } from "../settings/registry.js";
import { missionClient } from "./default-client.js";
import { MissionControlApp } from "./MissionControlApp.js";
import { PermissionRulesPage } from "./PermissionRulesPage.js";

/** The `__mission-control__` surface on every host. */
export function MissionControlSurface() {
  return <MissionControlApp client={missionClient()} />;
}

/** Settings › Permission rules (85.9). */
export function PermissionRulesSettingsPage(_props: SettingsPageProps) {
  return <PermissionRulesPage client={missionClient()} />;
}
