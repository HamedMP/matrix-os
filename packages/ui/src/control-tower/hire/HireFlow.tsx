"use client";

import { useEffect, useRef, useState } from "react";
import type { AccessSource, FactoryEmployee, FactoryFileSummary } from "@matrix-os/contracts/factory/client";
import { Button } from "../../Button.js";
import { Dialog } from "../../Dialog.js";
import type { ControlTowerClient, HireEmployeeInput } from "../client.js";
import { PanelClose } from "../primitives.js";
import { dialogStyle } from "../style.js";
import { nameSuggestions } from "../team-model.js";
import { AccessStep, NameStep, PlaceStep, ReviewStep, RoleStep } from "./HireSteps.js";
import { useRoleMeta } from "./use-role-meta.js";

type StepId = "role" | "name" | "access" | "place" | "review";
const STEPS: readonly { id: StepId; label: string; question: string }[] = [
  { id: "role", label: "Role", question: "What will they do?" },
  { id: "name", label: "Name", question: "What should we call them?" },
  { id: "access", label: "Thinking", question: "How do they think?" },
  { id: "place", label: "Computer", question: "Where do they work?" },
  { id: "review", label: "Review", question: "Ready to hire?" },
];

export interface HireFlowProps {
  open: boolean;
  client: ControlTowerClient;
  roles: readonly FactoryFileSummary[];
  employees: readonly FactoryEmployee[];
  /** Development only: offer a local employee on this computer instead of a factory computer. */
  localMode: boolean;
  onClose(): void;
  /** Resolves the hired employee, or null when the hire failed (the overview shows the notice). */
  onHire(input: HireEmployeeInput): Promise<FactoryEmployee | null>;
  onDescribeRoles?(): void;
}

/** The hire flow: role, name, access source, computer, review. Escape and the backdrop close it. */
export function HireFlow(props: HireFlowProps) {
  return <Dialog open={props.open} onClose={props.onClose} aria-label="Hire an employee" style={dialogStyle}>
    {props.open ? <HireForm {...props} /> : null}
  </Dialog>;
}

function HireForm({ client, roles, employees, localMode, onClose, onHire, onDescribeRoles }: HireFlowProps) {
  const usable = roles.filter((role) => role.version !== null);
  const meta = useRoleMeta(client, usable);
  const [step, setStep] = useState<StepId>("role");
  const [chosen, setChosen] = useState<string[]>(() => usable.length === 1 ? [usable[0]!.id] : []);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [access, setAccess] = useState<AccessSource>("own_login");
  const [local, setLocal] = useState(localMode);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const index = STEPS.findIndex((candidate) => candidate.id === step);
  const current = STEPS[index]!;
  const suggestions = nameSuggestions(employees.map((employee) => employee.name), chosen[0] ?? null);
  const trimmed = name.trim();
  const taken = employees.some((employee) => employee.status !== "retired" && employee.name.trim().toLowerCase() === trimmed.toLowerCase());
  const valid: Record<StepId, boolean> = { role: chosen.length > 0, name: trimmed.length > 0 && !taken, access: true, place: true, review: true };
  const roleNames = chosen.map((id) => usable.find((role) => role.id === id)?.name ?? id);

  // Moving between steps puts focus on the step's question, so screen readers announce it and Tab starts there.
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);

  const go = (delta: 1 | -1) => setStep(STEPS[Math.min(STEPS.length - 1, Math.max(0, index + delta))]!.id);
  const submit = async () => {
    if (step !== "review") {
      if (valid[step]) go(1);
      return;
    }
    if (busy) return;
    setBusy(true);
    let hired: FactoryEmployee | null = null;
    try {
      hired = await onHire({
        name: trimmed, local, accessSource: access, roles: chosen.map((roleId) => ({ roleId })), ...(title.trim() ? { title: title.trim() } : {}),
      });
    } finally {
      setBusy(false);
    }
    if (hired) onClose();
  };

  return <form className="ct-hire" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <div className="ct-hire__head">
      <ol className="ct-hire__steps" aria-label="Hire steps" style={{ flex: 1 }}>
        {STEPS.map((candidate, position) => <li key={candidate.id} className="ct-hire__step"
          data-state={position < index ? "done" : position === index ? "current" : "upcoming"} aria-current={position === index ? "step" : undefined}>
          {candidate.label}
        </li>)}
      </ol>
      <PanelClose label="Close" onClose={onClose} />
    </div>
    <h2 ref={heading} tabIndex={-1} className="ct-hire__q" style={{ outline: "none" }}>{current.question}</h2>
    <div className="ct-hire__body">
      {step === "role" ? <RoleStep roles={usable} meta={meta} chosen={chosen} onDescribe={onDescribeRoles}
        onToggle={(roleId, on) => setChosen((list) => on ? [...list, roleId] : list.filter((id) => id !== roleId))} /> : null}
      {step === "name" ? <>
        <NameStep name={name} title={title} suggestions={suggestions} onName={setName} onTitle={setTitle} />
        {taken ? <p className="ct-error" role="alert">Someone on the team is already called {trimmed}.</p> : null}
      </> : null}
      {step === "access" ? <AccessStep access={access} onAccess={setAccess} /> : null}
      {step === "place" ? <PlaceStep local={local} localMode={localMode} onLocal={setLocal} /> : null}
      {step === "review" ? <ReviewStep name={trimmed} title={title.trim()} roleNames={roleNames} access={access} local={local} /> : null}
    </div>
    <div className="ct-hire__foot">
      {index > 0 ? <Button variant="ghost" onClick={() => go(-1)}>Back</Button> : <Button variant="ghost" onClick={onClose}>Cancel</Button>}
      {step === "review"
        ? <Button type="submit" size="lg" disabled={busy}>{busy ? `Hiring ${trimmed}…` : `Hire ${trimmed}`}</Button>
        : <Button type="submit" disabled={!valid[step]}>Continue</Button>}
    </div>
  </form>;
}
