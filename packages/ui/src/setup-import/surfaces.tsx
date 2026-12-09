import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { ACADEMY_TITLE, academyTabRef } from "../academy/default-client.js";
import type { SettingsPageProps } from "../settings/registry.js";
import { studioHost } from "../studio/registry/studio-host.js";
import type { TabSurfaceProps } from "../studio/registry/registries.js";
import { BringYourSetupView } from "./BringYourSetupView.js";
import { setupImportClient } from "./default-client.js";

const actions = {
  onAcademy: () => studioHost.host.openTab(academyTabRef(), { title: ACADEMY_TITLE }),
  // Imported MCP servers whose keys were stripped wait in MCP & connectors for a Vault value.
  onFixKeys: () => studioHost.host.openSettings("mcp"),
};

/** The `__setup-import__` surface on every host; the tab's computer is the one scanned first. */
export function BringYourSetupSurface({ tabRef }: Partial<TabSurfaceProps>) {
  return <BringYourSetupView client={setupImportClient()} computerId={tabRef?.computerId ?? STUDIO_LOCAL_COMPUTER_ID} {...actions} />;
}

/** Settings › Bring your setup: the Settings frame draws the breadcrumb. */
export function BringYourSetupSettingsPage(_props: SettingsPageProps) {
  return <BringYourSetupView client={setupImportClient()} computerId={STUDIO_LOCAL_COMPUTER_ID} showCrumbs={false} embedded {...actions} />;
}
