import { Gauge, Sparkles, X } from "lucide-react";
import { studioHost } from "../studio/registry/studio-host.js";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { FleetAccount, FleetAgentShare, FleetLimit, FleetSnapshot } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { age, ago, money, pct, untilReset, USAGE_TONE } from "./board-model.js";
import { useLiveRefresh } from "./use-live-refresh.js";

const POLICY_TEXT = { ask: "Ask at limit · pauses safely.", hand_off: "Hand off at limit · moves automatically.", stop: "Stop at limit." } as const;

function meterLevel(value: number | null): "critical" | "warn" | "ok" | undefined {
  if (value === null) return undefined;
  if (value >= 95) return "critical";
  return value >= 80 ? "warn" : "ok";
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function AccountCard({ account, topAgent, now }: { account: FleetAccount; topAgent: string | null; now: Date }) {
  const flagged = account.level !== "ok";
  const weekly = account.weeklyPct === null ? "no weekly" : `${pct(account.weeklyPct)} · ${untilReset(account.weeklyResetsAt, now)}`;
  const meta = [account.agentCount === null ? "Agent count unavailable" : plural(account.agentCount, "agent"), topAgent, account.stale ? `stale ${age(account.observedAt, now)}` : null].filter(Boolean).join(" · ");
  return (
    <li className="mc-account" data-level={account.level} data-dim={account.stale ? "true" : undefined} aria-label={account.label}>
      <div className="mc-row">
        {isAgentMarkKind(account.harness) ? <AgentMark agent={account.harness} /> : null}
        <span className="mc-title mc-truncate">{account.label}</span>
        {flagged ? <Pill tone={USAGE_TONE[account.level]}>{pct(account.fiveHourPct)}</Pill> : null}
      </div>
      <div className="mc-meter-row">
        <span>5 h</span>
        <span className="sx-meter" data-level={account.level}><span style={{ width: `${account.fiveHourPct ?? 0}%` }} /></span>
        <span>{pct(account.fiveHourPct)} · {untilReset(account.resetsAt, now)}</span>
      </div>
      <div className="mc-meter-row">
        <span>Week</span>
        <span className="sx-meter" data-level={meterLevel(account.weeklyPct)}><span style={{ width: `${account.weeklyPct ?? 0}%` }} /></span>
        <span>{weekly}</span>
      </div>
      <span className="sx-meta">{meta}</span>
    </li>
  );
}

function topAgentOf(agents: readonly FleetAgentShare[], accountId: string): string | null {
  const top = agents.filter((agent) => agent.accountId === accountId).sort((a, b) => (b.sharePct ?? 0) - (a.sharePct ?? 0))[0];
  return top ? `${top.label} ${pct(top.sharePct)}` : null;
}

function CreditRow({ fleet }: { fleet: FleetSnapshot }) {
  const { creditMinor, creditLimitMinor } = fleet;
  const text = creditMinor === null ? "—" : `${money(creditMinor)}${creditLimitMinor ? ` / ${money(creditLimitMinor)}` : ""} left · fallback pool`;
  return (
    <div className="mc-credit">
      <Sparkles aria-hidden size={14} /><span className="mc-title">Matrix AI credit</span>
      {creditMinor !== null && creditLimitMinor ? <span className="sx-meter" data-level="ok"><span style={{ width: `${Math.min(100, (creditMinor / creditLimitMinor) * 100)}%` }} /></span> : null}
      <span className="sx-meta">{text}</span>
    </div>
  );
}

function AgentShareTable({ agents }: { agents: readonly FleetAgentShare[] }) {
  return (
    <>
      <div className="mc-block-head"><span>Per agent · last 5 hours</span><span>share of its account</span></div>
      <table className="sx-table mc-share-table" aria-label="Usage per agent">
        <tbody>
          {agents.map((agent) => (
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
  );
}

function LimitCallout({ limit, onMove }: { limit: FleetLimit; onMove?: (nodeIds: string[]) => void }) {
  return (
    <div className="mc-callout" role="status">
      <span className="mc-callout-title">{limit.title}</span>
      <span>Policy: {POLICY_TEXT[limit.policy]}</span>
      <div className="sx-row-actions">
        {onMove && limit.nodeIds.length > 0 ? <Button tone="studio" size="sm" onClick={() => onMove(limit.nodeIds)}>Move {plural(limit.nodeIds.length, "agent")}</Button> : null}
        <InfoTip label="Change the pool policy in Settings › Agents & providers." />
      </div>
    </div>
  );
}

function FleetBody({ fleet, now, onMove }: { fleet: FleetSnapshot; now: Date; onMove?: (nodeIds: string[]) => void }) {
  return (
    <>
      <span className="sx-meta">Account usage · computer load · {ago(fleet.observedAt, now)}</span>
      <div className="mc-block-head"><span>Accounts</span><span>5-hour and weekly windows</span></div>
      {/* Only a completed account read can say the inventory is empty (85.13); a missing source says so instead. */}
      {fleet.accounts.length === 0 ? (fleet.accountsSource === "unavailable"
        ? <span className="sx-meta">Usage unavailable · this computer can't read provider accounts yet</span>
        : <span className="sx-meta">No accounts yet · Connect one in <button type="button" className="mc-link" onClick={() => studioHost.host.openSettings("agents-providers")}>Agents &amp; providers</button></span>) : (
        <ul className="mc-grid-2 sx-list" style={{ display: "grid" }}>
          {fleet.accounts.map((account) => <AccountCard key={account.accountId} account={account} now={now} topAgent={topAgentOf(fleet.agents, account.accountId)} />)}
        </ul>
      )}
      <CreditRow fleet={fleet} />
      {fleet.agents.length > 0 ? <AgentShareTable agents={fleet.agents} /> : null}
      {fleet.limits.length > 0 ? <div className="mc-block-head"><span>Warnings and limits</span><span /></div> : null}
      {fleet.limits.map((limit) => <LimitCallout key={limit.accountId} limit={limit} onMove={onMove} />)}
    </>
  );
}

export interface FleetDrawerProps {
  client: Pick<AgentsMissionClient, "fleet">;
  onClose: () => void;
  onMove?: (nodeIds: string[]) => void;
  now?: Date;
}

/** Fleet drawer (Figma 85.5): usage per account in 5-hour and weekly windows, credit, per-agent share and limits. */
export function FleetDrawer({ client, onClose, onMove, now = new Date() }: FleetDrawerProps) {
  const fleet = useSectionResource((signal) => client.fleet.get({ signal }), "fleet");
  useLiveRefresh(fleet.reload, { intervalMs: 10_000, failing: fleet.status === "error", busy: fleet.status === "loading" });
  return (
    <div className="mc-drawer mc-fleet-drawer" data-testid="fleet-drawer">
      <div className="mc-drawer-head">
        <Gauge aria-hidden size={16} strokeWidth={1.75} />
        <h2 className="mc-drawer-title">Fleet</h2>
        <InfoTip label="Usage comes from each provider account. Values older than 10 minutes are marked stale, never shown as 0." />
        <Button tone="studio" variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X aria-hidden size={14} /></Button>
      </div>
      {fleet.status === "loading" && !fleet.data ? <SectionLoading slow={fleet.slow} label="Loading fleet" /> : null}
      {!fleet.data && fleet.status === "error" ? <SectionError title="Usage unavailable" onRetry={fleet.reload} /> : null}
      {fleet.data ? <FleetBody fleet={fleet.data} now={now} onMove={onMove} /> : null}
    </div>
  );
}
