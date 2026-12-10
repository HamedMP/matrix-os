import { ACADEMY_TITLE, academyTabRef } from "../academy/default-client.js";
import type { SettingsPageProps } from "../settings/registry.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { BringYourSetupView } from "./BringYourSetupView.js";
import { setupImportClient } from "./default-client.js";

const actions = {
  onAcademy: () => studioHost.host.openTab(academyTabRef(), { title: ACADEMY_TITLE }),
  // Imported MCP servers whose keys were stripped wait in MCP & connectors for a Vault value.
  onFixKeys: () => studioHost.host.openSettings("mcp"),
};

/**
 * The `__setup-import__` surface on every host. It scans the computers the server names (today the Matrix
 * computer itself), never a Studio computer id: on Electron Desktop Studio's "local" is this computer, which
 * the gateway cannot scan until local scanning through the desktop app exists.
 */
export function BringYourSetupSurface() {
  return <BringYourSetupView client={setupImportClient()} {...actions} />;
}

/** Settings › Bring your setup: the Settings frame draws the breadcrumb. */
export function BringYourSetupSettingsPage(_props: SettingsPageProps) {
  return <BringYourSetupView client={setupImportClient()} showCrumbs={false} embedded {...actions} />;
}
