"use client";

import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import { FirstRunHero } from "./FirstRunHero.js";
import { ControlTowerHeader, KpiTiles } from "./Header.js";
import { OnboardingCard } from "./OnboardingCard.js";
import type { OverviewDialog } from "./OverviewDialogs.js";
import type { overviewModel } from "./overview-model.js";
import { SetupChecklist } from "./SetupChecklist.js";
import type { ControlTowerData } from "./use-control-tower.js";

/** Above the tabs: title and actions, the first-run hero, the setup checklist, a new hire's onboarding, and the KPI tiles. */
export function OverviewTop({ data, model, factoryId: picked, onSelectFactory, onboarding, onDismissOnboarding, onOpenDialog, onSaveToken, onDescribe, onConnect, onOpenComputer, onLinkedAccounts }: {
  data: ControlTowerData; model: ReturnType<typeof overviewModel>; factoryId: string | null; onSelectFactory(factoryId: string | null): void;
  onboarding: FactoryEmployee | null; onDismissOnboarding(): void;
  onOpenDialog(dialog: OverviewDialog): void; onSaveToken(token: string): Promise<boolean>; onDescribe?(): void;
  onConnect?(integration: "linear" | "slack"): void; onOpenComputer?(employee: FactoryEmployee): void; onLinkedAccounts?(): void;
}) {
  const { status, factories, runs, metrics } = data;
  const { owner, firstRun, checklist, factoryId, factoryName } = model;
  const openHire = () => onOpenDialog("hire");
  const newTask = factoryId ? () => onOpenDialog("task") : undefined;
  return <>
    <ControlTowerHeader factoryName={factoryName} factories={factories} factoryId={picked} onSelectFactory={onSelectFactory} owner={owner} integrations={status.integrations} onConnect={onConnect}
      onNewTask={firstRun ? undefined : newTask} onHire={firstRun ? undefined : openHire}
      onChangeGithubToken={owner && status.localSetup?.githubToken ? () => onOpenDialog("token") : undefined}
      onLinkedAccounts={firstRun ? undefined : onLinkedAccounts} />
    {firstRun ? <FirstRunHero hasFactory={factories.length > 0} onHire={openHire} onDescribe={onDescribe} /> : null}
    {checklist && !checklist.complete ? <SetupChecklist steps={checklist.steps} next={checklist.next} localMode={status.localSetup !== null}
      onDescribe={onDescribe} onHire={openHire} onAssign={newTask} onSaveToken={onSaveToken} /> : null}
    {onboarding ? <OnboardingCard employee={onboarding} onOpenComputer={onOpenComputer} onDismiss={onDismissOnboarding} /> : null}
    {runs.length > 0 ? <KpiTiles metrics={metrics} /> : null}
  </>;
}
