import { useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

/** Settings › Permission rules (Figma 85.9): standing rules, the locked hard-deny list and the audit log. */
export function PermissionRulesPage({ client }: { client: AgentsMissionClient }) {
  const rules = useSectionResource((signal) => client.permissionRules.list({ signal }), "rules");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (rules.status === "loading" && !rules.data) return <SectionLoading slow={rules.slow} label="Loading rules" />;
  if (!rules.data) return <SectionError title="Rules unavailable" onRetry={rules.reload} />;
  const { rules: list, hardDeny, audit } = rules.data;

  const revoke = (ruleId: string, baseRevision: number) => {
    setBusy(ruleId);
    setError(null);
    client.permissionRules.revoke({ ruleId, baseRevision }).then(
      () => rules.reload(),
      (cause: unknown) => {
        console.warn("[mission-control] revoke failed", cause instanceof Error ? cause.name : "UnknownError");
        setError("Couldn't revoke. The rule still applies.");
        rules.reload();
      },
    ).finally(() => setBusy(null));
  };

  return (
    <section className="sx-body st-root" aria-label="Permission rules" data-testid="permission-rules">
      {error ? <p role="alert" className="sx-meta">{error}</p> : null}
      <SectionHeader label="Standing rules" count={list.length} actions={<InfoTip label="Rules expire after 30 days unused." />} />
      {list.length === 0 ? <EmptyState icon={ShieldCheck} title="No standing rules" description="Make one from an approval card." /> : (
        <ul className="sx-list">
          {list.map((rule) => (
            <li key={rule.id} className="sx-card" style={{ flexDirection: "row", alignItems: "center" }}>
              <Pill tone="info">{rule.scope}</Pill>
              <span className="sx-card-title">{rule.commandKind.replaceAll("_", " ")}</span>
              <span className="sx-meta sx-mono">{rule.matchPrefix.join(" ")}</span>
              <span className="sx-meta">{rule.scopeLabel} · used {rule.useCount}×</span>
              <span className="sx-spacer" />
              <Button tone="studio" variant="secondary" size="sm" disabled={busy === rule.id} onClick={() => revoke(rule.id, rule.revision)}>Revoke</Button>
            </li>
          ))}
        </ul>
      )}
      <SectionHeader label="Always asks" count={hardDeny.length} actions={<InfoTip label="These never become rules." />} />
      <ul className="sx-list">
        {hardDeny.map((kind) => <li key={kind} className="sx-list-row sx-meta"><Lock aria-hidden size={12} />{kind.replaceAll("_", " ")}</li>)}
      </ul>
      <SectionHeader label="Audit log" count={audit.length} />
      {audit.length === 0 ? <span className="sx-meta">No rule activity yet</span> : (
        <ul className="sx-list">{audit.map((event) => <li key={event.id} className="sx-meta">{event.kind} · {event.commandKind.replaceAll("_", " ")}</li>)}</ul>
      )}
    </section>
  );
}
