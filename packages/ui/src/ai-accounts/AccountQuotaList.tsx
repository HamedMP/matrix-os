import type { AccountPool, PoolCandidate, PoolHarness } from "@matrix-os/contracts/ai-accounts";
import { EllipsisVertical, Plus } from "lucide-react";
import { Button } from "../Button.js";
import { HARNESS_LABELS } from "./harness-labels.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { HarnessIcon } from "../agents-providers/AgentRow.js";
import { codingAgentArtworkSrc } from "../coding-agent-artwork.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Menu } from "../studio/shell/Menu.js";

export interface AccountObservation {
  windows: readonly { label: string; percent: number; detail: string; showLabel?: boolean; resetsAt?: string | null }[];
  inUseBy?: number;
  harnesses?: readonly PoolHarness[];
  fallbackDetail?: string;
  fallbackDetailHint?: string;
}

type Member = AccountPool["members"][number];

export function AccountMark({ member, observation }: { member: Member; observation?: AccountObservation }) {
  if (member.kind === "matrix_credit" || member.provider === "openrouter") {
    const asset = member.kind === "matrix_credit" ? "/matrix-logo.svg" : "/agents/settings/openrouter.svg";
    return <img className="mx-pool__mark mx-pool__provider-mark" alt="" src={codingAgentArtworkSrc(asset)} />;
  }
  const harness = observation?.harnesses?.[0] ?? member.harness;
  return <span className="mx-pool__mark">{harness === "antigravity"
    ? <AgentMark agent={harness} /> : <HarnessIcon harness={harness} />}</span>;
}

function sourceLabel(member: Member, observation?: AccountObservation) {
  const harnesses = observation?.harnesses?.length ? observation.harnesses : [member.harness];
  const label = harnesses.map(id => HARNESS_LABELS[id]).join(", ");
  switch (member.kind) {
    case "matrix_credit": return "Any harness · managed";
    case "personal_subscription": return `${label} · subscription`;
    case "team_seat": return `${label} · team seat`;
    case "api_key": return `${label} · API key`;
  }
}

export function AccountQuotaList({ members, observations, candidates, onAdd, onMove, onRemove, emptyLabel }: {
  members: Member[];
  /** Shown as the card's only row while the pool is empty. */
  emptyLabel?: string;
  observations?: Readonly<Record<string, AccountObservation>>;
  candidates: PoolCandidate[];
  onAdd(candidate: PoolCandidate): void;
  onMove(index: number, delta: number): void;
  onRemove(member: Member): void;
}) {
  const fallbacks = members.filter(member => member.enabled && member.autoSwitchTarget);
  return <section className="mx-settings-card mx-account-quotas" aria-label="Accounts">
    <header className="mx-settings-card__head">
      <h3 className="mx-settings-card__title">Accounts <small>{members.length}</small></h3>
      <Menu label="Add account" align="end" trigger={
        <Button tone="studio" size="sm" variant="outline" disabled={!candidates.length}><Plus aria-hidden />Add account</Button>
      } sections={[{ id: "candidates", items: candidates.map(candidate => ({
        id: candidate.accountRef, label: candidate.label, onSelect: () => onAdd(candidate),
      })) }]} />
    </header>
    {members.length === 0 && emptyLabel ? <p className="mx-account-quotas__empty">{emptyLabel}</p> : null}
    {members.map((member, index) => {
      const reading = observations?.[member.accountRef];
      const rank = fallbacks.findIndex(other => other.id === member.id) + 1;
      const active = reading?.inUseBy ?? 0;
      const label = active > 0 ? `In use · ${active} ${active === 1 ? "agent" : "agents"}` : reading?.inUseBy === 0 ? "Idle" : rank ? `Fallback ${rank}` : member.kind === "personal_subscription" ? "Manual only" : undefined;
      return <div key={member.id} className="mx-account-quotas__row">
        <div className="mx-account-quotas__name">
          <AccountMark member={member} observation={reading} />
          <div><strong>{member.label}</strong><small>{sourceLabel(member, reading)}</small></div>
        </div>
        <div className="mx-account-quotas__windows">
          {reading?.windows.map(window => <div key={window.label}>
            <div className="mx-budgets__bar" role="progressbar" aria-label={member.label + " " + window.label}
              aria-valuenow={window.percent} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: window.percent + "%" }} data-level={window.percent >= 80 ? "warn" : window.percent >= 50 && member.kind === "personal_subscription" ? "info" : "ok"} />
            </div>
            <small title={window.detail}>{window.showLabel === false ? window.detail : `${window.label} ${window.detail}`}</small>
          </div>)}
        </div>
        <div className="mx-account-quotas__actions">{label && <Pill tone={active ? "info" : member.kind === "matrix_credit" && rank ? "brand" : "neutral"}>{label}</Pill>}
          <Menu align="end" label={member.label + " options"} trigger={<IconButton icon={EllipsisVertical} label={member.label + " options"} />}
            sections={[{ id: "actions", items: [
              { id: "up", label: "Move up", disabled: index === 0, onSelect: () => onMove(index, -1) },
              { id: "down", label: "Move down", disabled: index === members.length - 1, onSelect: () => onMove(index, 1) },
              { id: "remove", label: "Remove from pool", destructive: true, onSelect: () => onRemove(member) },
            ] }]} />
        </div>
      </div>;
    })}
  </section>;
}
