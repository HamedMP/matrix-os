"use client";

import { Users } from "lucide-react";
import type { FactoryEmployee, FactoryFileSummary } from "@matrix-os/contracts/factory/client";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { ControlTowerClient } from "./client.js";
import { EMPLOYEE_STATUS_LABEL, employeeSemantic } from "./model.js";
import { ActionButton, EmptyState, StatusPill } from "./primitives.js";
import { focusRing, panelStyle, secondaryButtonClass, tone } from "./style.js";
import { MessageBox, ThreadMessages } from "./ThreadView.js";
import { useThread } from "./use-thread.js";

export interface EmployeesViewProps {
  client: ControlTowerClient;
  employees: readonly FactoryEmployee[];
  roles: readonly FactoryFileSummary[];
  owner: boolean;
  selectedId: string | null;
  onSelect(employeeId: string): void;
  onHire?(): void;
  runAction<T>(action: () => Promise<T>): Promise<T | null>;
  onOpenComputer?(employee: FactoryEmployee): void;
}

const ACCESS_LABEL = { matrix_ai: "Matrix AI credits", own_login: "Own login" } as const;

/** Employees: status, current stage, role versions (owner pins), access source, direct messages (owner), Open computer. */
export function EmployeesView({ client, employees, roles, owner, selectedId, onSelect, onHire, runAction, onOpenComputer }: EmployeesViewProps) {
  const active = employees.filter((employee) => employee.status !== "retired");
  if (active.length === 0) {
    return <EmptyState icon={<Users size={20} />} title="Hire your first employee"
      description="Each employee gets its own isolated factory computer and works the stages its roles allow."
      action={owner ? "Hire" : undefined} onAction={owner ? onHire : undefined} />;
  }
  const selected = active.find((employee) => employee.id === selectedId) ?? active[0]!;
  return <div className="grid min-h-0 grid-cols-[minmax(180px,240px)_1fr] gap-3 px-4 pb-4">
    <ul className="flex flex-col gap-1" aria-label="Employees">
      {active.map((employee) => <li key={employee.id}>
        <button type="button" aria-pressed={employee.id === selected.id} onClick={() => onSelect(employee.id)}
          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--bg-hover)] ${focusRing}`}
          style={tone.primary}>
          {employee.name}<StatusPill semantic={employeeSemantic(employee.status)}>{EMPLOYEE_STATUS_LABEL[employee.status]}</StatusPill>
        </button>
      </li>)}
    </ul>
    <EmployeeDetail key={selected.id} client={client} employee={selected} employees={employees} roles={roles} owner={owner}
      runAction={runAction} onOpenComputer={onOpenComputer} />
  </div>;
}

function EmployeeDetail({ client, employee, employees, roles, owner, runAction, onOpenComputer }: {
  client: ControlTowerClient; employee: FactoryEmployee; employees: readonly FactoryEmployee[]; roles: readonly FactoryFileSummary[];
  owner: boolean; runAction<T>(action: () => Promise<T>): Promise<T | null>; onOpenComputer?(employee: FactoryEmployee): void;
}) {
  return <section aria-label={`Employee ${employee.name}`} className="flex flex-col gap-3 rounded-2xl border p-4" style={panelStyle}>
    <header className="flex flex-wrap items-center gap-2">
      <h2 className="text-[14px] font-semibold" style={tone.primary}>{employee.name}</h2>
      <StatusPill semantic={employeeSemantic(employee.status)}>{EMPLOYEE_STATUS_LABEL[employee.status]}</StatusPill>
      <span className="text-[12px]" style={tone.secondary}>{employee.local ? "Local (development)" : "Factory computer"} · {ACCESS_LABEL[employee.accessSource]}</span>
    </header>
    <p className="text-[12.5px]" style={tone.secondary}>{employee.currentStageRunId ? "Working on a stage" : "Not working on a stage"}</p>

    <ul className="flex flex-col gap-1.5" aria-label="Roles">
      {employee.roles.map((pin) => {
        const latest = roles.find((role) => role.id === pin.roleId)?.version ?? pin.roleVersion;
        return <li key={pin.roleId} className="flex items-center gap-2 text-[13px]" style={tone.primary}>
          <span className="min-w-[90px]">{pin.roleId}</span>
          {owner ? <Select value={String(pin.roleVersion)}
            onValueChange={(value) => void runAction(() => client.pinRole(employee.id, { roleId: pin.roleId, roleVersion: Number(value), baseRevision: employee.revision }))}>
            <SelectTrigger size="sm" aria-label={`${pin.roleId} version`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {Array.from({ length: Math.max(latest, pin.roleVersion) }, (_, index) => index + 1).reverse().map((version) =>
                <SelectItem key={version} value={String(version)}>v{version}{version === latest ? " (latest)" : ""}</SelectItem>)}
            </SelectContent>
          </Select> : <span style={tone.secondary}>v{pin.roleVersion}</span>}
        </li>;
      })}
    </ul>

    {owner ? <DirectThread client={client} employee={employee} employees={employees} /> : null}

    <div className="flex flex-wrap gap-2">
      <ActionButton onClick={onOpenComputer ? () => onOpenComputer(employee) : undefined}>Open computer</ActionButton>
      {owner ? <button type="button" className={secondaryButtonClass}
        onClick={() => void runAction(() => client.retireEmployee(employee.id, employee.revision))}>Retire {employee.name}</button> : null}
    </div>
  </section>;
}

/** An employee's direct thread is the owner's alone; members steer employees through run threads. */
function DirectThread({ client, employee, employees }: { client: ControlTowerClient; employee: FactoryEmployee; employees: readonly FactoryEmployee[] }) {
  const thread = useThread(client, { employeeId: employee.id });
  return <div className="flex flex-col gap-2">
    <h3 className="text-[12px] font-semibold" style={tone.secondary}>Direct thread</h3>
    <ThreadMessages messages={thread.messages} employees={employees} empty={`No messages with ${employee.name} yet.`} />
    <MessageBox label={`Message ${employee.name}`} sending={thread.sending} error={thread.error} onSend={(body) => thread.send(body)} />
  </div>;
}
