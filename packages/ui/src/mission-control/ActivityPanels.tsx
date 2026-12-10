import { useState } from "react";
import { studioHost } from "../studio/registry/studio-host.js";
import { Lock, Pencil, ShieldCheck, Sparkles, Users } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { COMMAND_KIND_LABEL, type MissionActivity, type NeedsYouItem, type PendingPermission } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { Menu } from "../studio/shell/Menu.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { useMissionAction } from "./use-mission-action.js";

const HARD_DENY_TEXT: Record<string, string> = {
  git_push_protected: "Push to main", git_merge_pr: "Merge a PR", git_force_push: "Force-push", deploy_publish: "Deploy or publish",
  kill_pattern: "Kill by pattern", secrets_change: "Change secrets", spend_money: "Spend money",
};

export interface PermissionCardProps {
  client: AgentsMissionClient;
  approval: PendingPermission;
  onChanged: () => void;
}

/** Activity approval with Always allow… (Figma 85.8). Hard-deny kinds can only be approved once (MC-5.1). */
export function PermissionCard({ client, approval, onChanged }: PermissionCardProps) {
  const action = useMissionAction();
  const [editing, setEditing] = useState(false);
  const [prefix, setPrefix] = useState(() => approval.suggestedPrefix.join(" "));
  const kind = approval.commandKind ? COMMAND_KIND_LABEL[approval.commandKind] : approval.hardDeny ? HARD_DENY_TEXT[approval.hardDeny] ?? "Locked command" : "Command";
  const decide = (decision: "allow_once" | "allow_session" | "deny") =>
    action.run(decision, () => client.activity.decide({ approvalId: approval.approvalId, decision }), "Couldn't send your answer. The prompt is still waiting.", onChanged);
  const allow = (scope: "agent" | "project", matchPrefix?: string[]) =>
    action.run(`rule:${scope}`, () => client.permissionRules.create({ approvalId: approval.approvalId, scope, matchPrefix }), "Couldn't make the rule. Nothing was approved.", onChanged);
  const busy = action.busy !== null;
  return (
    <article className="mc-approval ph-no-capture" aria-label={`${approval.agentLabel} wants to run ${approval.command}`}>
      <div className="mc-row sx-meta">
        <ShieldCheck aria-hidden />
        <span>{approval.agentLabel} · {approval.harness} · {approval.computerName}</span>
        <span className="sx-spacer" />
        <Pill tone="needs-you">Permission</Pill>
      </div>
      <h3 className="mc-approval-title">Wants to run: <span className="sx-mono">{approval.command}</span></h3>
      <span className="sx-meta">{kind} · {approval.detail}</span>
      <div className="sx-row-actions">
        {approval.hardDeny ? (
          <>
            <Button tone="studio" size="sm" disabled={busy} onClick={() => decide("allow_once")}>Approve once</Button>
            <span className="mc-inline sx-meta"><Lock aria-hidden />Locked</span>
          </>
        ) : (
          <>
            <Button tone="studio" size="sm" disabled={busy} onClick={() => decide("allow_once")}>Approve</Button>
            <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => decide("allow_session")}>Approve for this chat</Button>
            {approval.ruleCapReached ? <span className="sx-meta">Too many rules · Review the list</span> : (
              <Menu label={`Always allow ${kind}`} trigger={<Button tone="studio" variant="outline" size="sm" disabled={busy}>Always allow…</Button>}
                sections={[
                  {
                    id: "scope", label: `Always allow "${kind}"`, items: [
                      { id: "agent", label: `For ${approval.agentLabel} only`, icon: ShieldCheck, shortcut: "Enter", onSelect: () => allow("agent") },
                      { id: "project", label: `All agents in ${approval.projectLabel}`, icon: Users, onSelect: () => allow("project") },
                      { id: "edit", label: "Edit the match…", icon: Pencil, onSelect: () => setEditing(true) },
                    ],
                  },
                  { id: "foot", label: "Approves now · expires 30d unused · revocable.", items: [] },
                ]} />
            )}
          </>
        )}
        <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => decide("deny")}>Deny</Button>
      </div>
      {editing ? (
        <form className="sx-row-actions" onSubmit={(event) => {
          event.preventDefault();
          const tokens = prefix.split(/\s+/).filter(Boolean).slice(0, 16);
          if (tokens.length > 0) allow("agent", tokens);
        }}>
          <Input tone="studio" aria-label="Match prefix" value={prefix} maxLength={512} onChange={(event) => setPrefix(event.target.value)} />
          <Button tone="studio" size="sm" type="submit" disabled={busy}>Allow for {approval.agentLabel}</Button>
          <Button tone="studio" variant="ghost" size="sm" type="button" onClick={() => setEditing(false)}>Cancel</Button>
        </form>
      ) : null}
      {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
    </article>
  );
}

const NEEDS_YOU_TEXT: Record<NeedsYouItem["kind"], string> = {
  question: "Question", permission: "Permission", auth: "Sign-in", out_of_usage: "Out of usage", stalled: "Stalled", deadlock: "Deadlock", maybe_input: "Guessed from output",
};

function NeedsYouRow({ item, onAct, onMove, onOpenAgent }: { item: NeedsYouItem; onAct: (item: NeedsYouItem, act: "dismiss") => void; onMove: (nodeIds: string[]) => void; onOpenAgent?: (nodeId: string) => void }) {
  const guess = item.kind === "maybe_input";
  return (
    <li className="mc-approval" data-kind={item.kind} aria-label={`${item.agentLabel}: ${item.title}`}>
      <div className="mc-row sx-meta">
        <Status status={guess ? "idle" : "needs-you"} />
        <span>{item.agentLabel} · {item.harness} · {item.computerName}</span>
        <span className="sx-spacer" />
        <Pill tone={guess ? "neutral" : "needs-you"}>{NEEDS_YOU_TEXT[item.kind]}</Pill>
      </div>
      <span className="mc-title">{item.title}</span>
      <span className="sx-meta">{item.detail}</span>
      <div className="sx-row-actions">
        {item.kind === "out_of_usage" && item.actionTarget ? <Button tone="studio" size="sm" onClick={() => onMove([item.nodeId])}>Move to {item.actionTarget}…</Button> : null}
        {item.kind === "auth" && item.actionTarget ? <Button tone="studio" size="sm" onClick={() => studioHost.host.openSettings("agents-providers")}>Sign in to {item.actionTarget}</Button> : null}
        {guess ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onAct(item, "dismiss")}>Not blocked</Button> : null}
        {/* A question, stall or deadlock is answered on the agent's own page (its node id is the page's lineage id). */}
        {!guess && onOpenAgent ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onOpenAgent(item.nodeId)}>Open agent</Button> : null}
      </div>
    </li>
  );
}

export interface ActivityPanelsProps {
  client: AgentsMissionClient;
  activity: MissionActivity;
  onChanged: () => void;
  onMove: (nodeIds: string[]) => void;
  onOpenRules?: () => void;
  /** Opens an agent's page (Needs you rows). */
  onOpenAgent?: (nodeId: string) => void;
}

/**
 * Activity in mission control (Figma 85.8, 85.11): the rule hint, permission cards with Always allow, approvals
 * today, and every blocked kind; guesses sit apart under Maybe blocked and never act on the agent.
 */
export function ActivityPanels({ client, activity, onChanged, onMove, onOpenRules, onOpenAgent }: ActivityPanelsProps) {
  const [hint, setHint] = useState(true);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const suggestion = hint ? activity.suggestion : null;
  const suggestedApproval = suggestion ? activity.approvals.find((entry) => entry.approvalId === suggestion.approvalId) : undefined;
  const create = useMissionAction();
  const structured = activity.needsYou.filter((item) => item.kind !== "maybe_input" && item.kind !== "permission");
  const dismissedIds = new Set(dismissed);
  const guesses = activity.needsYou.filter((item) => item.kind === "maybe_input" && !dismissedIds.has(item.id));
  return (
    <>
      {suggestion ? (
        <div className="mc-callout" data-tone="info" role="status" style={{ flexDirection: "row", alignItems: "center" }}>
          <Sparkles aria-hidden size={16} />
          <span>{suggestion.agentLabel} asked {COMMAND_KIND_LABEL[suggestion.commandKind]} {suggestion.count}× today.</span>
          <span className="sx-spacer" />
          {suggestedApproval ? (
            <Button tone="studio" variant="secondary" size="sm" disabled={create.busy !== null}
              onClick={() => create.run("hint", () => client.permissionRules.create({ approvalId: suggestion.approvalId, scope: "agent" }), "Couldn't make the rule.", onChanged)}>
              Create rule
            </Button>
          ) : null}
          <Button tone="studio" variant="ghost" size="sm" onClick={() => setHint(false)}>Not now</Button>
        </div>
      ) : null}
      {create.error ? <p role="alert" className="sx-meta">{create.error}</p> : null}
      <div className="mc-layout">
        <div className="sx-body">
          {activity.approvals.length > 0 ? (
            <section className="mc-panel ph-no-capture" aria-label="Permission prompts">
              {activity.approvals.map((approval) => <PermissionCard key={approval.approvalId} client={client} approval={approval} onChanged={onChanged} />)}
            </section>
          ) : null}
          {structured.length > 0 ? (
            <section className="sx-body ph-no-capture" aria-label="Needs you">
              <h2 className="mc-group-label"><Status status="needs-you" />Needs you <span className="mc-tab-count">{structured.length + activity.approvals.length}</span></h2>
              <ul className="mc-panel sx-list">{structured.map((item) => <NeedsYouRow key={item.id} item={item} onMove={onMove} onOpenAgent={onOpenAgent} onAct={() => undefined} />)}</ul>
            </section>
          ) : null}
          {guesses.length > 0 ? (
            <section className="sx-body ph-no-capture" aria-label="Maybe blocked">
              <h2 className="mc-group-label">Maybe blocked <InfoTip label="Guessed from screen output. Never pings, never counts in Needs you, and never types into the agent." /></h2>
              <ul className="mc-panel sx-list mc-dim">{guesses.map((item) => <NeedsYouRow key={item.id} item={item} onMove={onMove} onAct={() => setDismissed((prev) => [...prev, item.id])} />)}</ul>
            </section>
          ) : null}
          {activity.approvals.length === 0 && structured.length === 0 && guesses.length === 0 ? <p className="sx-meta">You're all caught up.</p> : null}
        </div>
        <aside className="mc-panel" aria-label="Approvals today">
          <div className="mc-panel-body">
            <span className="mc-title">Approvals today</span>
            {activity.today.map((row) => <div key={row.agentLabel} className="mc-row"><span className="mc-title">{row.agentLabel} · {row.harness}</span><span className="mc-row-end">{row.summary}</span></div>)}
            <div className="mc-row"><span className="mc-title">Standing rules</span><span className="mc-row-end">{activity.ruleCount} rules · used {activity.ruleUses} times</span></div>
            {onOpenRules ? <Button tone="studio" variant="ghost" size="sm" onClick={onOpenRules}>Open Permission rules</Button> : null}
          </div>
        </aside>
      </div>
    </>
  );
}
