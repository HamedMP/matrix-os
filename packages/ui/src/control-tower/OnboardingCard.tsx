"use client";

import { Check, TerminalSquare } from "lucide-react";
import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { EmployeeAvatar, PanelClose } from "./primitives.js";
import { employeePresence } from "./team-model.js";

type Phase = "setup" | "login" | "ready";
const PHASES: readonly { id: Phase; label: string }[] = [
  { id: "setup", label: "Setting up computer" },
  { id: "login", label: "Sign in" },
  { id: "ready", label: "Ready" },
];

function phaseOf(employee: FactoryEmployee): Phase | "unreachable" {
  if (employee.status === "provisioning") return "setup";
  if (employee.status === "needs_login") return "login";
  if (employee.status === "unreachable") return "unreachable";
  return "ready";
}

const HEADLINE: Record<Phase | "unreachable", (name: string) => string> = {
  setup: (name) => `Setting up ${name}'s computer`,
  login: (name) => `${name} needs to sign in`,
  ready: (name) => `${name} is ready for work`,
  unreachable: (name) => `${name}'s computer is not answering`,
};

const DETAIL: Record<Phase | "unreachable", string> = {
  setup: "This takes a few minutes. You can keep working; this card updates by itself.",
  login: "Open their terminal and sign in to Claude or Codex once. They pick up work when it finishes.",
  ready: "They take the next card for their role.",
  unreachable: "It will retry on its own. Open the computer to check on it.",
};

/** A new hire's onboarding, live from the events stream: computer setup, sign-in, ready. */
export function OnboardingCard({ employee, onOpenComputer, onDismiss }: {
  employee: FactoryEmployee; onOpenComputer?(employee: FactoryEmployee): void; onDismiss(): void;
}) {
  const phase = phaseOf(employee);
  const reached = phase === "unreachable" ? 0 : PHASES.findIndex((candidate) => candidate.id === phase);
  return <section className="ct-onboard" aria-label={`Onboarding ${employee.name}`} aria-live="polite" data-slot="control-tower-onboarding">
    <div className="ct-onboard__who">
      <EmployeeAvatar name={employee.name} size={40} presence={employeePresence(employee)} />
      <span className="ct-section" style={{ gap: 2 }}>
        <span style={{ fontSize: 15, lineHeight: "22px", fontWeight: 600 }}>{HEADLINE[phase](employee.name)}</span>
        <span className="ct-quiet" style={{ fontSize: 13, lineHeight: "18px", maxWidth: 360 }}>{DETAIL[phase]}</span>
      </span>
    </div>
    <ol className="ct-onboard__track" aria-label="Onboarding steps">
      {PHASES.map((candidate, index) => {
        const state = index < reached || phase === "ready" ? "done" : index === reached ? "current" : "upcoming";
        return <li key={candidate.id} style={{ display: "contents" }}>
          {index > 0 ? <span className="ct-onboard__bar" data-done={index <= reached ? "" : undefined} aria-hidden /> : null}
          <span className="ct-onboard__stage" data-state={state}>
            {state === "done" ? <Check size={14} aria-hidden /> : state === "current" ? <span className="ct-spinner" aria-hidden /> : null}
            {candidate.label}
          </span>
        </li>;
      })}
    </ol>
    <span style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
      {phase === "login" || phase === "unreachable"
        ? <Button onClick={onOpenComputer ? () => onOpenComputer(employee) : undefined} disabled={!onOpenComputer}>
          <TerminalSquare size={15} aria-hidden />{phase === "login" ? `Open ${employee.name}'s terminal to sign in` : `Open ${employee.name}'s computer`}
        </Button> : null}
      <PanelClose label={phase === "ready" ? "Dismiss" : "Hide onboarding"} onClose={onDismiss} />
    </span>
  </section>;
}
