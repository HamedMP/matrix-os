import type { SettingsPageProps } from "../settings/registry.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { setupImportClient, setupImportTabRef, SETUP_IMPORT_TITLE } from "../setup-import/default-client.js";
import { importHintText } from "../setup-import/setup-import-model.js";
import { ComputeOnboardingFlow } from "./ComputeOnboardingFlow.js";
import { computeNodesClient } from "./default-client.js";
import type { ImportHint } from "./PairingPanel.js";

/** After approval, scan the new machine with Bring your setup and offer the import (87.2). */
async function loadImportHint(nodeId: string, signal: AbortSignal): Promise<ImportHint | null> {
  const scan = await setupImportClient().scan({ computerId: nodeId }, { signal });
  const text = importHintText(scan);
  if (!text) return null;
  return { text, onImport: () => studioHost.host.openTab(setupImportTabRef(nodeId), { title: SETUP_IMPORT_TITLE }) };
}

/** The `__add-computer__` surface on every host. */
export function AddComputerSurface() {
  return <ComputeOnboardingFlow client={computeNodesClient()} loadImportHint={loadImportHint} />;
}

/** Settings › Add a computer: the Settings frame draws the breadcrumb. */
export function AddComputerSettingsPage(_props: SettingsPageProps) {
  return <ComputeOnboardingFlow client={computeNodesClient()} showCrumbs={false} loadImportHint={loadImportHint} embedded />;
}
