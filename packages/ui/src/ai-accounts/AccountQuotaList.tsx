import type { AccountPool, PoolCandidate } from "@matrix-os/contracts/ai-accounts";
import { Plus } from "lucide-react";
import { Button } from "../Button.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Menu } from "../studio/shell/Menu.js";

export interface AccountObservation {
  windows: readonly { label: string; percent: number; detail: string }[];
  inUseBy?: number;
}

type Member = AccountPool["members"][number];

function sourceLabel(member: Member) {
  switch (member.kind) {
    case "matrix_credit": return "Any harness · managed";
    case "personal_subscription": return `${member.provider} · subscription`;
    case "team_seat": return `${member.provider} · team seat`;
    case "api_key": return `${member.provider} · API key`;
  }
}

export function AccountQuotaList({ members, observations, candidates, onAdd }: {
  members: Member[];
  observations?: Readonly<Record<string, AccountObservation>>;
  candidates: PoolCandidate[];
  onAdd(candidate: PoolCandidate): void;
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
    {members.map(member => {
      const reading = observations?.[member.accountRef];
      const rank = fallbacks.findIndex(other => other.id === member.id) + 1;
      const active = reading?.inUseBy ?? 0;
      const label = active > 0 ? `In use · ${active} ${active === 1 ? "agent" : "agents"}` : rank ? `Fallback ${rank}` : member.kind === "personal_subscription" ? "Manual only" : reading ? "Idle" : undefined;
      return <div key={member.id} className="mx-account-quotas__row">
        <div className="mx-account-quotas__name">
          <AgentMark agent={member.kind === "matrix_credit" ? "matrix" : member.harness} />
          <div><strong>{member.label}</strong><small>{sourceLabel(member)}</small></div>
        </div>
        <div className="mx-account-quotas__windows">
          {reading?.windows.map(window => <div key={window.label}>
            <div className="mx-budgets__bar" role="progressbar" aria-label={member.label + " " + window.label}
              aria-valuenow={window.percent} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: window.percent + "%" }} data-reached={window.percent >= 80 || undefined} />
            </div>
            <small>{window.label} {window.detail}</small>
          </div>)}
        </div>
        {label && <Pill tone={active ? "info" : "neutral"}>{label}</Pill>}
      </div>;
    })}
  </section>;
}
