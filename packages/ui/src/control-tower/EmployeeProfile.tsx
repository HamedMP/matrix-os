"use client";

import { useState } from "react";
import { Monitor } from "lucide-react";
import type { FactoryEmployee, FactoryFileSummary, FactoryRun } from "@matrix-os/contracts/factory/client";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { ControlTowerClient } from "./client.js";
import { costText } from "./model.js";
import { IdentitySection } from "./IdentitySection.js";
import { ActionButton, EmployeeFace, PanelClose, PresenceLabel } from "./primitives.js";
import { employeePresence } from "./team-model.js";
import { MessageBox, ThreadMessages } from "./ThreadView.js";
import { useThread } from "./use-thread.js";

const ACCESS_LABEL = { matrix_ai: "Matrix AI credits", own_login: "Own Claude or Codex login" } as const;

/** One employee in the side panel: status, identity (owner edits), roles (owner pins versions), the direct thread (owner), Open computer, Retire (owner). */
export function EmployeeProfile({ client, employee, employees, roles, run, owner, onClose, runAction, onOpenComputer, onOpenRun }: {
  client: ControlTowerClient; employee: FactoryEmployee; employees: readonly FactoryEmployee[]; roles: readonly FactoryFileSummary[];
  run: FactoryRun | null; owner: boolean; onClose(): void; runAction<T>(action: () => Promise<T>): Promise<T | null>;
  onOpenComputer?(employee: FactoryEmployee): void; onOpenRun(run: FactoryRun): void;
}) {
  const [confirmRetire, setConfirmRetire] = useState(false);
  const presence = employeePresence(employee, run?.status);
  return <section aria-label={`Employee ${employee.name}`} style={{ display: "contents" }}>
    <header className="ct-panel__head">
      <EmployeeFace client={client} employee={employee} size={52} presence={presence} />
      <span className="ct-section" style={{ gap: 2, flex: 1, minWidth: 0 }}>
        <h2 className="ct-panel__title">{employee.name}</h2>
        {employee.title ? <span className="ct-quiet" style={{ fontSize: 13 }}>{employee.title}</span> : null}
        <PresenceLabel presence={presence} />
        <span className="ct-muted" style={{ fontSize: 12 }}>{employee.local ? "This computer (local test mode)" : "Factory computer"}, {ACCESS_LABEL[employee.accessSource]}</span>
      </span>
      <PanelClose label="Close employee" onClose={onClose} />
    </header>
    <div className="ct-panel__body">
      {run ? <button type="button" className="ct-run" onClick={() => onOpenRun(run)} aria-label={`Open ${run.taskKey ?? run.title}`}>
        <span className="ct-run__top"><span className="ct-mono">{run.taskKey}</span><span style={{ marginLeft: "auto", fontSize: 12 }}>{run.currentStage}</span></span>
        <span className="ct-run__title">{run.title}</span>
        <span className="ct-run__foot">{costText(run.usage)}</span>
      </button> : null}

      <IdentitySection client={client} employee={employee} owner={owner} />

      <div className="ct-section">
        <h3 className="ct-section__label">Roles</h3>
        <ul className="ct-section" style={{ gap: 6 }} aria-label="Roles">
          {employee.roles.map((pin) => {
            const latest = roles.find((role) => role.id === pin.roleId)?.version ?? pin.roleVersion;
            return <li key={pin.roleId} style={{ display: "flex", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
              <span style={{ fontWeight: 500, textTransform: "capitalize" }}>{pin.roleId}</span>
              {owner ? <Select value={String(pin.roleVersion)}
                onValueChange={(value) => void runAction(() => client.pinRole(employee.id, { roleId: pin.roleId, roleVersion: Number(value), baseRevision: employee.revision }))}>
                <SelectTrigger size="sm" aria-label={`${pin.roleId} version`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Array.from({ length: Math.max(latest, pin.roleVersion) }, (_, index) => index + 1).reverse().map((version) =>
                    <SelectItem key={version} value={String(version)}>v{version}{version === latest ? " (latest)" : ""}</SelectItem>)}
                </SelectContent>
              </Select> : <span className="ct-chip ct-mono">v{pin.roleVersion}</span>}
            </li>;
          })}
        </ul>
      </div>

      {owner ? <DirectMessages client={client} employee={employee} employees={employees} /> : null}
    </div>
    <footer className="ct-panel__foot">
      <ActionButton onClick={onOpenComputer ? () => onOpenComputer(employee) : undefined}><Monitor size={14} aria-hidden />Open computer</ActionButton>
      {owner ? <span style={{ marginLeft: "auto", display: "flex", gap: 4, alignItems: "center" }}>
        {confirmRetire ? <>
          <span className="ct-quiet" style={{ fontSize: 13 }}>Retire {employee.name}? They stop taking new work.</span>
          <ActionButton onClick={() => setConfirmRetire(false)}>Keep</ActionButton>
          <ActionButton tone="danger" onClick={() => void runAction(() => client.retireEmployee(employee.id, employee.revision)).then((done) => { if (done) onClose(); })}>
            Retire {employee.name}
          </ActionButton>
        </> : <ActionButton tone="danger" onClick={() => setConfirmRetire(true)}>Retire…</ActionButton>}
      </span> : null}
    </footer>
  </section>;
}

/** An employee's direct thread is the owner's alone; members steer employees through run threads. */
function DirectMessages({ client, employee, employees }: { client: ControlTowerClient; employee: FactoryEmployee; employees: readonly FactoryEmployee[] }) {
  const thread = useThread(client, { employeeId: employee.id });
  return <div className="ct-section">
    <h3 className="ct-section__label">Direct messages</h3>
    <ThreadMessages messages={thread.messages} employees={employees} empty={`No messages with ${employee.name} yet. Ask a question or give a standing instruction.`} />
    <MessageBox label={`Message ${employee.name}`} sending={thread.sending} error={thread.error} onSend={(body) => thread.send(body)} />
  </div>;
}
