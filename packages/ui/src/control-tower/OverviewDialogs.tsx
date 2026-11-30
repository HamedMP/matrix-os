"use client";

import type { FactoryEmployee, FactoryFileSummary } from "@matrix-os/contracts/factory/client";
import { Dialog } from "../Dialog.js";
import type { ControlTowerClient } from "./client.js";
import { NewFactoryTaskDialog } from "./Dialogs.js";
import { HireFlow } from "./hire/HireFlow.js";
import { PanelClose } from "./primitives.js";
import { DevTokenForm } from "./SetupChecklist.js";
import { dialogStyle } from "./style.js";

export type OverviewDialog = "hire" | "task" | "token" | null;

/** The overview's modal flows: hire (owner), change the local GitHub token (owner), new task. */
export function OverviewDialogs({ dialog, onClose, client, owner, roles, employees, localMode, factoryId, runAction, onSaveToken, onOpenChat, onHired }: {
  dialog: OverviewDialog; onClose(): void; client: ControlTowerClient; owner: boolean; roles: readonly FactoryFileSummary[];
  employees: readonly FactoryEmployee[]; localMode: boolean; factoryId: string | null; runAction<T>(action: () => Promise<T>): Promise<T | null>;
  onSaveToken(token: string): Promise<boolean>; onOpenChat?(prompt: string): void; onHired(employee: FactoryEmployee): void;
}) {
  return <>
    {owner ? <HireFlow open={dialog === "hire"} client={client} roles={roles} employees={employees} localMode={localMode}
      onClose={onClose} onDescribeRoles={onOpenChat ? () => { onClose(); onOpenChat("Add a role to my software factory."); } : undefined}
      onHire={async (input) => {
        const hired = await runAction(() => client.hireEmployee(input));
        if (hired) onHired(hired);
        return hired;
      }} /> : null}
    {owner ? <Dialog open={dialog === "token"} onClose={onClose} aria-label="Change GitHub token" style={dialogStyle}>
      {dialog === "token" ? <div className="ct-hire" style={{ width: "min(520px, calc(100vw - 32px))" }}>
        <div className="ct-hire__head"><h2 className="ct-hire__q">Change GitHub token</h2><PanelClose label="Close" onClose={onClose} /></div>
        <DevTokenForm onSave={async (token) => {
          const saved = await onSaveToken(token);
          if (saved) onClose();
          return saved;
        }} />
      </div> : null}
    </Dialog> : null}
    <NewFactoryTaskDialog open={dialog === "task"} factoryId={factoryId} onClose={onClose}
      onCreate={async (input) => Boolean(await runAction(() => client.createTask(input)))} />
  </>;
}
