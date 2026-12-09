import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import type { SettingsPageProps } from "../settings/registry.js";
import { BringYourSetupView } from "./BringYourSetupView.js";
import { setupImportClient } from "./default-client.js";

/** The `__setup-import__` surface on every host (scans this computer until the picker lands). */
export function BringYourSetupSurface() {
  return <BringYourSetupView client={setupImportClient()} computerId={STUDIO_LOCAL_COMPUTER_ID} />;
}

/** Settings › Bring your setup. */
export function BringYourSetupSettingsPage(_props: SettingsPageProps) {
  return <BringYourSetupView client={setupImportClient()} computerId={STUDIO_LOCAL_COMPUTER_ID} />;
}
