"use client";

import { useMemo, useState, type ReactNode } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { AlertCircle } from "lucide-react";
import type { FactoryEmployee, FactoryRun } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { useMinuteClock } from "../chat/use-minute-clock.js";
import type { ControlTowerClient } from "./client.js";
import { EmployeeProfile } from "./EmployeeProfile.js";
import { EmployeesView, employeeRun } from "./EmployeesView.js";
import { FilesView } from "./FilesView.js";
import { LinkedAccountsPanel } from "./LinkedAccountsPanel.js";
import {
  groupRunsByColumn, readControlTowerSelection, writeControlTowerSelection,
  type ControlTowerSelection, type ControlTowerTab, type SelectionStorage,
} from "./model.js";
import { OverviewSkeleton, SidePanel } from "./primitives.js";
import { RunPage } from "./RunPage.js";
import { RunsTab } from "./RunsTab.js";
import { OverviewDialogs, type OverviewDialog } from "./OverviewDialogs.js";
import { SetupNotice } from "./SetupNotice.js";
import { brandHueVars } from "./style.js";
import { overviewModel } from "./overview-model.js";
import { NoticeToast } from "./Header.js";
import { OverviewTop } from "./OverviewTop.js";
import { useControlTower, type ControlTowerData, type ControlTowerState } from "./use-control-tower.js";
import { useRunWorkers } from "./use-run-workers.js";

export interface ControlTowerProps {
  client: ControlTowerClient;
  /** Where the selected tab, run, employee and file are remembered; omit to keep them for this mount only. */
  storage?: SelectionStorage;
  selectionKey?: string;
  /** Opens Matrix Chat with a starting prompt (factory designer). */
  onOpenChat?(prompt: string): void;
  /** Opens an employee's computer (switch runtime) in the surface. */
  onOpenComputer?(employee: FactoryEmployee): void;
  /** Opens the run's board card (its chat). */
  onOpenCard?(run: FactoryRun): void;
  onOpenUrl?(url: string): void;
  onOpenLinear?(run: FactoryRun): void;
  /** Starts connecting Linear or Slack in the surface's settings. */
  onConnect?(integration: "linear" | "slack"): void;
  active?: boolean;
}

const FACTORY_PROMPT = "Set up a software factory for my project.";

function Root({ children }: { children: ReactNode }) {
  return <div className="ct-root" style={brandHueVars} data-slot="control-tower">{children}</div>;
}

/** Control Tower: the team, runs by stage, factories and roles. One component on every desktop surface. */
export function ControlTower({ client, storage, selectionKey, active = true, ...links }: ControlTowerProps) {
  const nowMs = useMinuteClock(active);
  const [selection, setSelection] = useState<ControlTowerSelection>(() => readControlTowerSelection(selectionKey ? storage : undefined, selectionKey ?? ""));
  const tower = useControlTower(client, selection.factoryId);

  const select = (patch: Partial<ControlTowerSelection>) => {
    const next = { ...selection, ...patch };
    setSelection(next);
    if (selectionKey) writeControlTowerSelection(storage, selectionKey, next);
  };

  if (tower.phase === "loading" && !tower.data) return <Root><OverviewSkeleton /></Root>;
  if (!tower.data) {
    return <Root><div role="alert" className="ct-alert">
      <AlertCircle size={20} aria-hidden />
      <span>Control Tower could not be loaded.</span>
      <Button variant="secondary" onClick={tower.reload}>Try again</Button>
    </div></Root>;
  }
  if (!tower.data.status.available) return <Root><SetupNotice code={tower.data.status.code ?? "factory_unavailable"} onOpenChat={links.onOpenChat} /></Root>;
  return <Root><ControlTowerBody client={client} data={tower.data} tower={tower} selection={selection} select={select} nowMs={nowMs} {...links} /></Root>;
}

function ControlTowerBody({ client, data, tower, selection, select, nowMs, onOpenChat, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear, onConnect }: {
  client: ControlTowerClient; data: ControlTowerData; tower: ControlTowerState; selection: ControlTowerSelection;
  select(patch: Partial<ControlTowerSelection>): void; nowMs: number;
} & Omit<ControlTowerProps, "client" | "storage" | "selectionKey" | "active">) {
  const [dialog, setDialog] = useState<OverviewDialog>(null);
  const [onboardingId, setOnboardingId] = useState<string | null>(null);
  const [linkedOpen, setLinkedOpen] = useState(false);
  const { status, employees, factories, roles, runs } = data;
  const columns = useMemo(() => groupRunsByColumn(runs), [runs]);
  const workers = useRunWorkers(client, runs);
  const model = overviewModel(data, selection);
  const { owner, tabs, tab, factoryId, activeEmployees, firstRun, counts } = model;
  const onboarding = onboardingId ? employees.find((employee) => employee.id === onboardingId) ?? null : null;
  const openHire = () => setDialog("hire");
  const saveToken = async (token: string) => Boolean(await tower.run(async () => {
    await client.saveDevGithubToken(token);
    return true;
  }));
  const describe = onOpenChat ? () => onOpenChat(FACTORY_PROMPT) : undefined;
  const newTask = factoryId ? () => setDialog("task") : undefined;
  const selectedEmployee = tab === "employees" ? activeEmployees.find((employee) => employee.id === selection.employeeId) ?? null : null;

  return <>
    <div className="ct-scroll">
      <OverviewTop data={data} model={model} factoryId={selection.factoryId} onSelectFactory={(id) => select({ factoryId: id, runId: null })} onboarding={onboarding} onDismissOnboarding={() => setOnboardingId(null)} onOpenDialog={setDialog}
        onSaveToken={saveToken} onDescribe={describe} onConnect={onConnect} onOpenComputer={onOpenComputer}
        onLinkedAccounts={() => setLinkedOpen(true)} />

      <Tabs.Root value={tab} onValueChange={(value) => select({ tab: value as ControlTowerTab })}>
        <Tabs.List aria-label="Control Tower" className="ct-tabs">
          {tabs.map((item) => <Tabs.Trigger key={item.id} value={item.id} className="ct-tab">
            {item.label}{counts[item.id] ? <span className="ct-tab__count" aria-hidden>{counts[item.id]}</span> : null}
          </Tabs.Trigger>)}
        </Tabs.List>
        <Tabs.Content value="runs">
          <RunsTab firstRun={firstRun} owner={owner} columns={columns} workers={workers} employees={employees}
            nowMs={nowMs} selectedRunId={selection.runId} onSelectRun={(runId) => select({ runId })}
            onNewTask={newTask} onOpenChat={onOpenChat} />
        </Tabs.Content>
        <Tabs.Content value="employees">
          <EmployeesView client={client} employees={employees} runs={runs} workers={workers} owner={owner} nowMs={nowMs}
            selectedId={selectedEmployee?.id ?? null} onSelect={(employeeId) => select({ employeeId })} onHire={owner ? openHire : undefined} />
        </Tabs.Content>
        {owner ? <>
          <Tabs.Content value="factories">
            <FilesView client={client} kind="factory" files={factories} selectedId={selection.fileId} onSelect={(fileId) => select({ fileId })}
              runAction={tower.run} onOpenChat={onOpenChat} />
          </Tabs.Content>
          <Tabs.Content value="roles">
            <FilesView client={client} kind="role" files={roles} selectedId={selection.fileId} onSelect={(fileId) => select({ fileId })}
              runAction={tower.run} onOpenChat={onOpenChat} />
          </Tabs.Content>
        </> : null}
      </Tabs.Root>
    </div>

    {tab === "runs" && selection.runId ? <SidePanel label="Run details" onClose={() => select({ runId: null })}>
      <RunPage key={selection.runId} client={client} runId={selection.runId} employees={employees} nowMs={nowMs} onClose={() => select({ runId: null })}
        runAction={tower.run} onOpenComputer={onOpenComputer} onOpenCard={onOpenCard} onOpenUrl={onOpenUrl} onOpenLinear={onOpenLinear} />
    </SidePanel> : null}
    {selectedEmployee ? <SidePanel label="Employee details" onClose={() => select({ employeeId: null })}>
      <EmployeeProfile key={selectedEmployee.id} client={client} employee={selectedEmployee} employees={employees} roles={roles} owner={owner}
        run={employeeRun(selectedEmployee, runs, workers)} onClose={() => select({ employeeId: null })} runAction={tower.run} onOpenComputer={onOpenComputer}
        onOpenRun={(run) => select({ tab: "runs", runId: run.id, employeeId: null })} />
    </SidePanel> : null}

    {linkedOpen ? <SidePanel label="Linked accounts" onClose={() => setLinkedOpen(false)}>
      <LinkedAccountsPanel client={client} owner={owner} onClose={() => setLinkedOpen(false)} />
    </SidePanel> : null}

    {tower.notice ? <NoticeToast notice={tower.notice} onDismiss={tower.dismissNotice} /> : null}

    <OverviewDialogs dialog={dialog} onClose={() => setDialog(null)} client={client} owner={owner} roles={roles} employees={employees}
      localMode={status.localMode} factoryId={factoryId} runAction={tower.run} onSaveToken={saveToken} onOpenChat={onOpenChat}
      onHired={(employee) => setOnboardingId(employee.id)} />
  </>;
}

