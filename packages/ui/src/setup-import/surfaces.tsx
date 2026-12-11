import { useState } from "react";
import { Download } from "lucide-react";
import { ACADEMY_TITLE, academyTabRef } from "../academy/default-client.js";
import { Button } from "../Button.js";
import type { SettingsPageProps } from "../settings/registry.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { BringYourSetupView, SetupImportFrame, type BringYourSetupViewProps, type SetupImportRunLocation } from "./BringYourSetupView.js";
import { setupImportBinding, setupImportClient } from "./default-client.js";

// One opaque locator per renderer. A new gateway binding never reuses the old locator.
let rememberedRun: { bindingId: number; location: SetupImportRunLocation } | null = null;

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
export function BringYourSetupSettingsPage({ onReturnToApp }: SettingsPageProps) {
  const { id, client } = setupImportBinding();
  return <SettingsImportFlow key={id} bindingId={id} client={client} onReturnToApp={onReturnToApp} />;
}

function SettingsImportFlow({ bindingId, client, onReturnToApp }: {
  bindingId: number;
  client: BringYourSetupViewProps["client"];
  onReturnToApp?: () => void;
}) {
  const [saved, setSaved] = useState(() => rememberedRun?.bindingId === bindingId ? rememberedRun.location : null);
  const remember = (location: SetupImportRunLocation | null) => {
    if (location) rememberedRun = { bindingId, location };
    else if (rememberedRun?.bindingId === bindingId) rememberedRun = null;
  };
  const view: BringYourSetupViewProps = {
    ...actions, client, showCrumbs: false, embedded: true,
    onBackground: onReturnToApp, onOpenStudio: onReturnToApp, onRememberRun: remember,
  };
  if (!saved) return <BringYourSetupView {...view} />;
  return <ReattachImport location={saved} view={view} onStartAgain={() => { remember(null); setSaved(null); }} />;
}

function ReattachImport({ location, view, onStartAgain }: {
  location: SetupImportRunLocation;
  view: BringYourSetupViewProps;
  onStartAgain: () => void;
}) {
  const run = useSectionResource(async (signal) => {
    const fresh = await view.client.runs.get({ runId: location.runId }, { signal });
    if (fresh.id !== location.runId) throw new Error("Import run did not match the saved run");
    return fresh;
  }, location.runId);
  if (run.data) return <BringYourSetupView {...view} initialWorkflow={{ run: run.data, showReport: location.showReport }} />;
  return (
    <SetupImportFrame embedded>
      {run.status === "error" ? (
        <EmptyState icon={Download} title="Couldn't reopen this import" description="Check the connection and retry, or start a new scan."
          actions={<>
            <Button tone="studio" variant="secondary" size="sm" onClick={run.reload}>Retry</Button>
            <Button tone="studio" variant="secondary" size="sm" onClick={onStartAgain}>Start again</Button>
          </>} />
      ) : <SectionLoading slow={run.slow} label="Reopening import" />}
    </SetupImportFrame>
  );
}
