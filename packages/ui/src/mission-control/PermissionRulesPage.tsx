import { useState } from "react";
import { History, Lock, ShieldCheck } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { COMMAND_KIND_LABEL, type PermissionRule } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { Pill } from "../studio/primitives/Pill.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { age } from "./board-model.js";
import { useMissionAction } from "./use-mission-action.js";

/** The locked hard-deny groups (MC-5.1), in the order Figma 85.9 shows them. */
export const HARD_DENY_GROUPS = [
  { title: "Push main · merge PR · force-push", detail: "Never auto-allowed.", kinds: ["git_push_protected", "git_merge_pr", "git_force_push"] },
  { title: "Deploy · publish · spend", detail: "Deploys, publishes, paid resources.", kinds: ["deploy_publish", "spend_money"] },
  { title: "Kill by pattern · secrets", detail: "pkill/killall, secret stores, tokens.", kinds: ["kill_pattern", "secrets_change"] },
] as const;

type View = "all" | "agent" | "project" | "audit";

function RuleRow({ rule, busy, onRevoke, now }: { rule: PermissionRule; busy: boolean; onRevoke: () => void; now: Date }) {
  const daysLeft = Math.floor((Date.parse(rule.expiresAt) - now.getTime()) / 86_400_000);
  const match = rule.matchPrefix.length > 0 ? ` · ${rule.matchPrefix.join(" ")} …` : "";
  return (
    <div className="mc-panel-row">
      <ShieldCheck aria-hidden size={16} />
      <span className="mc-stack">
        <span className="mc-title">{COMMAND_KIND_LABEL[rule.commandKind]}{rule.commandKind === "run_tests" ? match : ""}</span>
        <span className="sx-meta">{rule.originLabel} · {rule.useCount}× · {rule.lastUsedAt ? `${age(rule.lastUsedAt, now)} ago` : "not used yet"}{daysLeft <= 7 ? ` · ${Math.max(0, daysLeft)}d left` : ""}</span>
      </span>
      <span className="sx-spacer" />
      <Pill tone={rule.scope === "agent" ? "info" : "brand"}>{rule.scope === "agent" ? "Agent" : "Project"} · {rule.scopeLabel}</Pill>
      <Button tone="studio" variant="outline" size="sm" disabled={busy} onClick={onRevoke}>Revoke</Button>
    </div>
  );
}

/** Settings › Permission rules (Figma 85.9): agent and project rules, the locked hard denies and the audit log. */
export function PermissionRulesPage({ client, now = new Date() }: { client: AgentsMissionClient; now?: Date }) {
  const rules = useSectionResource((signal) => client.permissionRules.list({ signal }), "rules");
  const action = useMissionAction();
  const [view, setView] = useState<View>("all");

  if (rules.status === "loading" && !rules.data) return <SectionLoading slow={rules.slow} label="Loading rules" />;
  if (!rules.data) return <SectionError title="Rules unavailable" onRetry={rules.reload} />;
  const { rules: list, audit } = rules.data;
  const agentRules = list.filter((rule) => rule.scope === "agent");
  const projectRules = list.filter((rule) => rule.scope === "project");
  const revoke = (rule: PermissionRule) => action.run(rule.id, () => client.permissionRules.revoke({ ruleId: rule.id, baseRevision: rule.revision }), "Couldn't revoke. The rule still applies.", rules.reload);
  const group = (title: string, detail: string, entries: PermissionRule[]) => (entries.length === 0 ? null : (
    <section className="mc-panel" aria-label={title}>
      <div className="mc-panel-head"><span className="mc-title">{title}</span><span className="sx-meta">{detail}</span></div>
      {entries.map((rule) => <RuleRow key={rule.id} rule={rule} now={now} busy={action.busy === rule.id} onRevoke={() => revoke(rule)} />)}
    </section>
  ));

  return (
    <section className="sx-body st-root" aria-label="Permission rules" data-testid="permission-rules">
      <div className="mc-row">
        <PageTabs label="Rules" value={view} onChange={(id) => setView(id as View)} items={[
          { id: "all", label: `All rules · ${list.length}` }, { id: "agent", label: `Agent · ${agentRules.length}` },
          { id: "project", label: `Project · ${projectRules.length}` }, { id: "audit", label: "Audit log" },
        ]} />
        <InfoTip label="Commands are classified on the server from the harness's structured input. Compound or unknown commands never match a rule." />
      </div>
      <span className="sx-meta">Server-classified rules · expire 30d unused · audited.</span>
      {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
      {view === "audit" ? (
        <section className="mc-panel" aria-label="Audit log">
          {audit.length === 0 ? <div className="mc-panel-body sx-meta">No rule activity yet</div> : audit.map((event) => (
            <div key={event.id} className="mc-panel-row sx-meta"><History aria-hidden size={14} />{event.kind} · {COMMAND_KIND_LABEL[event.commandKind]} · {age(event.at, now)} ago</div>
          ))}
        </section>
      ) : (
        <>
          {list.length === 0 ? <EmptyState icon={ShieldCheck} title="No standing rules" description="Make one from an approval card." /> : null}
          {view !== "project" ? group("Agent rules", "Follows agent across moves.", agentRules) : null}
          {view !== "agent" ? group("Project rules", "All project agents.", projectRules) : null}
          {view === "all" ? (
            <section className="mc-panel" aria-label="Hard denies">
              <div className="mc-panel-head"><span className="mc-title">Hard denies</span><span className="sx-meta">Approve once only.</span></div>
              {HARD_DENY_GROUPS.map((entry) => (
                <div key={entry.title} className="mc-panel-row">
                  <Lock aria-hidden size={16} />
                  <span className="mc-stack"><span className="mc-title">{entry.title}</span><span className="sx-meta">{entry.detail}</span></span>
                  <span className="sx-spacer" />
                  <Pill tone="failed">Never allowed</Pill>
                  <span className="sx-meta">Can't be allowed</span>
                </div>
              ))}
            </section>
          ) : null}
          <div className="mc-row sx-meta">
            <History aria-hidden />All rule events logged.
            <Button tone="studio" variant="ghost" size="sm" onClick={() => setView("audit")}>Open audit log</Button>
          </div>
        </>
      )}
    </section>
  );
}
