"use client";

import { useMemo, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { Factory } from "lucide-react";
import type { FactoryEmployee, FactoryRun } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { useMinuteClock } from "../chat/use-minute-clock.js";
import type { ControlTowerClient } from "./client.js";
import { HireDialog, NewFactoryTaskDialog } from "./Dialogs.js";
import { DevGithubTokenNotice } from "./DevGithubTokenNotice.js";
import { ControlTowerHeader, NoticeToast } from "./Header.js";
import { EmployeesView } from "./EmployeesView.js";
import { FilesView } from "./FilesView.js";
import {
  CONTROL_TOWER_TABS, groupRunsByColumn, readControlTowerSelection, writeControlTowerSelection,
  type ControlTowerSelection, type RunColumns, type ControlTowerTab, type SelectionStorage,
} from "./model.js";
import { EmptyState } from "./primitives.js";
import { focusRing, tone } from "./style.js";
import { RunPage } from "./RunPage.js";
import { RunsBoard } from "./RunsBoard.js";
import { SetupNotice } from "./SetupNotice.js";
import { useControlTower, type ControlTowerData, type ControlTowerState } from "./use-control-tower.js";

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

const OWNER_TABS: ReadonlySet<ControlTowerTab> = new Set(["factories", "roles"]);

/** Control Tower: runs by stage, a run page, employees, factories and roles. One component on every desktop surface. */
export function ControlTower({ client, storage, selectionKey, onOpenChat, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear, onConnect, active = true }: ControlTowerProps) {
  const nowMs = useMinuteClock(active);
  const [selection, setSelection] = useState<ControlTowerSelection>(() => readControlTowerSelection(selectionKey ? storage : undefined, selectionKey ?? ""));
  const tower = useControlTower(client, selection.factoryId);

  const select = (patch: Partial<ControlTowerSelection>) => {
    const next = { ...selection, ...patch };
    setSelection(next);
    if (selectionKey) writeControlTowerSelection(storage, selectionKey, next);
  };

  if (tower.phase === "loading" && !tower.data) {
    return <div role="status" className="flex flex-1 items-center justify-center py-16 text-[13px]" style={tone.muted}>Loading Control Tower…</div>;
  }
  if (!tower.data) {
    return <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-[13px]" style={tone.secondary}>
      Control Tower could not be loaded.
      <Button variant="secondary" size="sm" onClick={tower.reload}>Try again</Button>
    </div>;
  }

  if (!tower.data.status.available) return <SetupNotice code={tower.data.status.code ?? "factory_unavailable"} onOpenChat={onOpenChat} />;
  return <ControlTowerBody client={client} data={tower.data} tower={tower} selection={selection} select={select} nowMs={nowMs}
    onOpenChat={onOpenChat} onOpenComputer={onOpenComputer} onOpenCard={onOpenCard} onOpenUrl={onOpenUrl} onOpenLinear={onOpenLinear} onConnect={onConnect} />;
}

function ControlTowerBody({ client, data, tower, selection, select, nowMs, onOpenChat, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear, onConnect }: {
  client: ControlTowerClient; data: ControlTowerData; tower: ControlTowerState; selection: ControlTowerSelection;
  select(patch: Partial<ControlTowerSelection>): void; nowMs: number;
} & Omit<ControlTowerProps, "client" | "storage" | "selectionKey" | "active">) {
  const [dialog, setDialog] = useState<"hire" | "task" | null>(null);
  const { status, employees, factories, roles, metrics, runs } = data;
  const columns = useMemo(() => groupRunsByColumn(runs), [runs]);
  const owner = status.role === "owner";
  const tabs = CONTROL_TOWER_TABS.filter((tab) => owner || !OWNER_TABS.has(tab.id));
  const tab = tabs.some((candidate) => candidate.id === selection.tab) ? selection.tab : "runs";
  // With several factories the picker chooses one (or all, with no New task target); otherwise the only one is used.
  const factoryId = selection.factoryId ?? (factories.length > 1 ? null : factories[0]?.id ?? runs[0]?.factoryId ?? null);
  const factoryName = factories.find((file) => file.id === factoryId)?.name ?? factoryId;
  const noFactory = owner && factories.length === 0;

  return <div className="relative flex min-h-0 flex-1 flex-col" style={{ isolation: "isolate" }} data-slot="control-tower">
    <ControlTowerHeader factoryName={factoryName} factories={factories} factoryId={selection.factoryId}
      onSelectFactory={(id) => select({ factoryId: id, runId: null })} owner={owner} metrics={metrics} integrations={status.integrations} onConnect={onConnect}
      onNewTask={factoryId ? () => setDialog("task") : undefined} onHire={() => setDialog("hire")} />
    {owner && status.localSetup && !status.localSetup.githubToken
      ? <DevGithubTokenNotice onSave={async (token) => Boolean(await tower.run(async () => {
          await client.saveDevGithubToken(token);
          return true;
        }))} /> : null}

    <Tabs.Root value={tab} onValueChange={(value) => select({ tab: value as ControlTowerTab })} className="flex min-h-0 flex-1 flex-col">
      <Tabs.List aria-label="Control Tower" className="flex gap-1 px-4 pb-2">
        {tabs.map((item) => <Tabs.Trigger key={item.id} value={item.id}
          className={`rounded-lg px-2.5 py-1 text-[13px] hover:bg-[var(--bg-hover)] data-[state=active]:bg-[var(--bg-hover)] data-[state=active]:font-semibold ${focusRing}`}
          style={tone.primary}>{item.label}</Tabs.Trigger>)}
      </Tabs.List>

      <Tabs.Content value="runs" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <RunsTab client={client} noFactory={noFactory} columns={columns} employees={employees} nowMs={nowMs} selectedRunId={selection.runId}
          onSelectRun={(runId) => select({ runId })} runAction={tower.run} onOpenChat={onOpenChat} onOpenComputer={onOpenComputer}
          onOpenCard={onOpenCard} onOpenUrl={onOpenUrl} onOpenLinear={onOpenLinear} />
      </Tabs.Content>
      <Tabs.Content value="employees" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <EmployeesView client={client} employees={employees} roles={roles} owner={owner} selectedId={selection.employeeId}
          onSelect={(employeeId) => select({ employeeId })} onHire={() => setDialog("hire")} runAction={tower.run} onOpenComputer={onOpenComputer} />
      </Tabs.Content>
      {owner ? <>
        <Tabs.Content value="factories" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <FilesView client={client} kind="factory" files={factories} selectedId={selection.fileId} onSelect={(fileId) => select({ fileId })}
            runAction={tower.run} onOpenChat={onOpenChat} />
        </Tabs.Content>
        <Tabs.Content value="roles" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <FilesView client={client} kind="role" files={roles} selectedId={selection.fileId} onSelect={(fileId) => select({ fileId })}
            runAction={tower.run} onOpenChat={onOpenChat} />
        </Tabs.Content>
      </> : null}
    </Tabs.Root>

    {tower.notice ? <NoticeToast notice={tower.notice} onDismiss={tower.dismissNotice} /> : null}

    {owner ? <HireDialog open={dialog === "hire"} roles={roles} localMode={status.localMode} onClose={() => setDialog(null)}
      onHire={async (input) => Boolean(await tower.run(() => client.hireEmployee(input)))} /> : null}
    <NewFactoryTaskDialog open={dialog === "task"} factoryId={factoryId} onClose={() => setDialog(null)}
      onCreate={async (input) => Boolean(await tower.run(() => client.createTask(input)))} />
  </div>;
}


function RunsTab({ client, noFactory, columns, employees, nowMs, selectedRunId, onSelectRun, runAction, onOpenChat, ...links }: {
  client: ControlTowerClient; noFactory: boolean; columns: RunColumns; employees: readonly FactoryEmployee[]; nowMs: number;
  selectedRunId: string | null; onSelectRun(runId: string | null): void; runAction<T>(action: () => Promise<T>): Promise<T | null>;
} & Pick<ControlTowerProps, "onOpenChat" | "onOpenComputer" | "onOpenCard" | "onOpenUrl" | "onOpenLinear">) {
  if (noFactory) {
    return <EmptyState icon={<Factory size={20} />} title="Describe your factory in Chat"
      description="Tell Matrix Chat how your team builds: who implements, who reviews, which checks run, and who merges."
      action={onOpenChat ? "Open Chat" : undefined} onAction={onOpenChat ? () => onOpenChat("Set up a software factory for my project.") : undefined} />;
  }
  return <>
    <RunsBoard columns={columns} selectedRunId={selectedRunId} onSelect={(run) => onSelectRun(run.id)} />
    {selectedRunId ? <RunPage key={selectedRunId} client={client} runId={selectedRunId} employees={employees} nowMs={nowMs}
      onClose={() => onSelectRun(null)} runAction={runAction} {...links} /> : null}
  </>;
}
