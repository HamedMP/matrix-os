import { Gauge, Sparkles, X } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { FleetAccount } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { age, money, pct, untilReset, USAGE_TONE } from "./board-model.js";

const POLICY_TEXT = { ask: "Ask at limit · pauses safely.", hand_off: "Hand off at limit · moves automatically.", stop: "Stop at limit." } as const;

function AccountCard({ account, topAgent, now }: { account: FleetAccount; topAgent: string | null; now: Date }) {
  const hot = account.level === "critical" || account.level === "out";
  return (
    <li className="mc-account" data-level={account.level} data-dim={account.stale ? "true" : undefined} aria-label={account.label}>
      <div className="mc-row">
        {isAgentMarkKind(account.harness) ? <AgentMark agent={account.harness} /> : null}
        <span className="mc-title mc-truncate">{account.label}</span>
        {hot || account.level === "warn" ? <Pill tone={USAGE_TONE[account.level]}>{pct(account.fiveHourPct)}</Pill> : null}
      </div>
      <div className="mc-meter-row">
        <span>5 h</span>
        <span className="sx-meter" data-level={account.level}><span style={{ width: `${account.fiveHourPct ?? 0}%` }} /></span>
        <span>{pct(account.fiveHourPct)} · {untilReset(account.resetsAt, now)}</span>
      </div>
      <div className="mc-meter-row">
        <span>Week</span>
        <span className="sx-meter" data-level={(account.weeklyPct ?? 0) >= 95 ? "critical" : (account.weeklyPct ?? 0) >= 80 ? "warn" : undefined}><span style={{ width: `${account.weeklyPct ?? 0}%` }} /></span>
        <span>{account.weeklyPct === null ? "no weekly" : `${pct(account.weeklyPct)} · ${untilReset(account.weeklyResetsAt, now)}`}</span>
      </div>
      <span className="sx-meta">{account.agentCount} agent{account.agentCount === 1 ? "" : "s"}{topAgent ? ` · ${topAgent}` : ""}{account.stale ? ` · stale ${age(account.observedAt, now)}` : ""}</span>
    </li>
  );
}

export interface FleetDrawerProps {
  client: AgentsMissionClient;
  onClose: () => void;
  onMove: (nodeIds: string[]) => void;
  now?: Date;
}

/** Fleet drawer (Figma 85.5): usage per account in 5-hour and weekly windows, credit, per-agent share and limits. */
export function FleetDrawer({ client, onClose, onMove, now = new Date() }: FleetDrawerProps) {
  const fleet = useSectionResource((signal) => client.fleet.get({ signal }), "fleet");
  const data = fleet.data;
  return (
    <div className="mc-drawer" data-testid="fleet-drawer">
      <div className="mc-drawer-head">
        <Gauge aria-hidden size={16} strokeWidth={1.75} />
        <h2 className="mc-drawer-title">Fleet</h2>
        <InfoTip label="Usage comes from each provider account. Values older than 10 minutes are marked stale, never shown as 0." />
        <Button tone="studio" variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X aria-hidden size={14} /></Button>
      </div>
      {fleet.status === "loading" && !data ? <SectionLoading slow={fleet.slow} label="Loading fleet" /> : null}
      {!data && fleet.status === "error" ? <SectionError title="Usage unavailable" onRetry={fleet.reload} /> : null}
      {data ? (
        <>
          <span className="sx-meta">Account usage · computer load · {age(data.observedAt, now)} ago</span>
          <div className="mc-block-head"><span>Accounts</span><span>5-hour and weekly windows</span></div>
          {data.accounts.length === 0 ? <span className="sx-meta">No accounts yet · Connect one in Agents &amp; providers</span> : (
            <ul className="mc-grid-2 sx-list" style={{ display: "grid" }}>
              {data.accounts.map((account) => {
                const top = data.agents.filter((agent) => agent.accountId === account.accountId).sort((a, b) => (b.sharePct ?? 0) - (a.sharePct ?? 0))[0];
                return <AccountCard key={account.accountId} account={account} now={now} topAgent={top ? `${top.label} ${pct(top.sharePct)}` : null} />;
              })}
            </ul>
          )}
          <div className="mc-row mc-option">
            <span className="mc-row"><Sparkles aria-hidden size={14} /><span className="mc-title">Matrix AI credit</span></span>
            {data.creditMinor !== null && data.creditLimitMinor ? <span className="sx-meter"><span style={{ width: `${Math.min(100, (data.creditMinor / data.creditLimitMinor) * 100)}%` }} /></span> : null}
            <span className="sx-meta">{data.creditMinor === null ? "—" : `${money(data.creditMinor)}${data.creditLimitMinor ? ` / ${money(data.creditLimitMinor)}` : ""} left · fallback pool`}</span>
          </div>
          {data.agents.length > 0 ? (
            <>
              <div className="mc-block-head"><span>Per agent · last 5 hours</span><span>share of its account</span></div>
              <table className="sx-table" aria-label="Usage per agent">
                <tbody>
                  {data.agents.map((agent) => (
                    <tr key={agent.lineageId}>
                      <td className="mc-title">{agent.label}</td>
                      <td className="sx-meta">{agent.harness} · {agent.accountLabel}</td>
                      <td><span className="sx-meter" data-level={(agent.sharePct ?? 0) >= 50 ? "warn" : undefined}><span style={{ width: `${agent.sharePct ?? 0}%` }} /></span></td>
                      <td className="sx-meta">{pct(agent.sharePct)}{agent.amount ? ` · ${agent.amount}` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}
          {data.limits.length > 0 ? (
            <>
              <div className="mc-block-head"><span>Warnings and limits</span><span /></div>
              {data.limits.map((limit) => (
                <div key={limit.accountId} className="mc-callout" role="status">
                  <span className="mc-callout-title">{limit.title}</span>
                  <span>Policy: {POLICY_TEXT[limit.policy]}</span>
                  <div className="sx-row-actions">
                    {limit.nodeIds.length > 0 ? <Button tone="studio" size="sm" onClick={() => onMove(limit.nodeIds)}>Move {limit.nodeIds.length} agent{limit.nodeIds.length === 1 ? "" : "s"}</Button> : null}
                    <InfoTip label="Change the pool policy in Settings › Agents & providers." />
                  </div>
                </div>
              ))}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
