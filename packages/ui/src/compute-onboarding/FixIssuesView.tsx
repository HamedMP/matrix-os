import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeIssue, ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ALSO_CAUGHT, ISSUE_ACTION_LABEL, ISSUE_COPY, issueTag, type IssueAction } from "./compute-model.js";
import { DetailsToggle, PageHero } from "./PageHero.js";

/** Host-side fixes that belong to other surfaces (mission control moves jobs, placement routes the browser). */
export type HostIssueAction = Extract<IssueAction, "use_main" | "keep_off" | "move_jobs">;

function fixLine(issue: ComputeIssue, node: ComputeNode): string | null {
  if (issue.fixCommand) return `$ ${issue.fixCommand}`;
  if (issue.kind === "low_ram" && node.capacity) return `Profile: low-ram · max_agents=${node.capacity.maxConcurrentAgents} · browser=${node.hasBrowser ? "on" : "off"}`;
  return null;
}

/** Figma 87.4: one card per problem, each with a plain message and one fix. */
export function FixIssuesView({ client, crumbs, onHostAction, onBack, embedded = false }: {
  client: ComputeNodesClient;
  crumbs?: readonly string[];
  onBack?: () => void;
  /** Wired by the host when it can carry out a move or a routing change; the buttons are disabled without it. */
  onHostAction?: (nodeId: string, action: HostIssueAction) => void;
  embedded?: boolean;
}) {
  const nodes = useSectionResource((signal) => client.list({ signal }), "compute-issues");
  const [details, setDetails] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (node: ComputeNode, issue: ComputeIssue, action: IssueAction) => {
    setNote(null);
    if (action === "copy_fix") {
      const line = issue.fixCommand;
      if (!line || !navigator.clipboard) return;
      navigator.clipboard.writeText(line).then(() => setNote("Fix copied. Run it on the machine."), (cause: unknown) => {
        console.warn("[compute] copy failed", cause instanceof Error ? cause.name : "UnknownError");
      });
      return;
    }
    if (action === "retry_lan" || action === "verify" || action === "rescan") {
      setBusy(true);
      client.readiness({ nodeId: node.id }).then((readiness) => {
        const failed = readiness.checks.filter((check) => check.state === "failed").length;
        setNote(failed === 0 ? `${node.displayName} passed its checks.` : `${node.displayName} still fails ${failed} ${failed === 1 ? "check" : "checks"}.`);
        nodes.reload();
      }, (cause: unknown) => {
        console.warn("[compute] recheck failed", cause instanceof Error ? cause.name : "UnknownError");
        setNote("Couldn't reach Matrix to check. Try again.");
      }).finally(() => setBusy(false));
      return;
    }
    onHostAction?.(node.id, action);
  };

  const cards = nodes.data?.flatMap((node) => node.issues.map((issue) => ({ node, issue }))) ?? [];
  let body;
  if (!nodes.data) body = nodes.status === "error" ? <SectionError title="Diagnostics unavailable" onRetry={nodes.reload} /> : <SectionLoading slow={nodes.slow} label="Loading diagnostics" />;
  else if (cards.length === 0) body = <EmptyState icon={CheckCircle2} title="Nothing to fix" description="Every computer passed its checks." />;
  else {
    body = (
      <div className="cx-grid-2">
        {cards.map(({ node, issue }) => {
          const copy = ISSUE_COPY[issue.kind];
          const line = fixLine(issue, node);
          const actions = [copy.primary, copy.secondary].filter((action): action is IssueAction => action !== null && (action !== "copy_fix" || Boolean(issue.fixCommand)));
          return (
            <article key={`${node.id}:${issue.kind}`} className="cx-card" data-testid="compute-issue" aria-label={copy.title(node.displayName)}>
              <div className="cx-card-head"><Pill tone={copy.tone}>{issueTag(issue.kind, node)}</Pill></div>
              <h2 className="cx-card-title">{copy.title(node.displayName)}</h2>
              <p className="cx-meta">{issue.message}</p>
              {line ? <pre className="cx-code"><span className="cx-code-line">{line}</span></pre> : null}
              <div className="cx-actions">
                {actions.map((action, index) => {
                  const host = action === "use_main" || action === "keep_off" || action === "move_jobs";
                  return (
                    <Button key={action} tone="studio" size="sm" variant={index === 0 ? "primary" : "secondary"}
                      disabled={busy || (host && !onHostAction)} onClick={() => run(node, issue, action)}>{ISSUE_ACTION_LABEL[action]}</Button>
                  );
                })}
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  return (
    <div className="cx-page ph-no-capture" data-embedded={embedded ? "true" : undefined} data-testid="fix-issues">
      <PageHero crumbs={crumbs} title="Fix connection issues" subtitle="Plain diagnosis and one fix." />
      {note ? <p role="status" className="cx-meta">{note}</p> : null}
      {body}
      <div className="cx-card" data-tone="muted">
        <div className="cx-card-head"><span className="cx-meta">{ALSO_CAUGHT}</span><span className="cx-spacer" /><DetailsToggle open={details} onToggle={() => setDetails((value) => !value)} /></div>
        {details ? <p className="cx-meta">Matrix also explains SSH host-key changes (never bypassed), org device policy, unsupported CPUs, missing tar or gzip, and expired or denied codes.</p> : null}
      </div>
      {onBack ? <div className="cx-actions"><Button tone="studio" variant="secondary" size="sm" onClick={onBack}>Back</Button></div> : null}
    </div>
  );
}
