import { useState } from "react";
import { Server } from "lucide-react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { capacityChips, nodeFooter, nodeReachLabel, nodeStatusPill, nodeSubtitle } from "./compute-model.js";
import { PageHero } from "./PageHero.js";

type Panel = { kind: "configure" | "remove"; nodeId: string } | null;

function ConfigureForm({ node, busy, onSave }: { node: ComputeNode; busy: boolean; onSave: (input: { displayName: string; keepAwakeOnAc: boolean }) => void }) {
  const [name, setName] = useState(node.displayName);
  const [keepAwake, setKeepAwake] = useState(node.keepAwakeOnAc);
  const trimmed = name.trim();
  return (
    <div className="cx-actions" data-testid="configure-node">
      <Input tone="studio" aria-label="Computer name" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />
      <span className="cx-meta">Keep awake on AC</span>
      <Switch label="Keep awake on AC" checked={keepAwake} onCheckedChange={setKeepAwake} />
      <Button tone="studio" size="sm" disabled={busy || trimmed.length === 0} onClick={() => onSave({ displayName: trimmed, keepAwakeOnAc: keepAwake })}>Save</Button>
    </div>
  );
}

function RemoveForm({ node, busy, onRemove }: { node: ComputeNode; busy: boolean; onRemove: (confirmName: string) => void }) {
  const [typed, setTyped] = useState("");
  return (
    <div className="cx-stack cx-stack-tight" data-testid="remove-node">
      <p className="cx-meta">Revokes its key and stops matrix-node. Files, repos and transcripts on {node.displayName} stay. Type the name to confirm.</p>
      <div className="cx-actions">
        <Input tone="studio" aria-label="Type the computer name" placeholder={node.displayName} value={typed} maxLength={64} onChange={(event) => setTyped(event.target.value)} />
        <Button tone="studio" variant="destructive" size="sm" disabled={busy || typed !== node.displayName} onClick={() => onRemove(typed)}>Remove</Button>
      </div>
    </div>
  );
}

/** Figma 87.3: every paired computer with capacity, power profile and Configure / Update / Remove. */
export function ComputeNodesList({ client, crumbs, onAdd, onFix, embedded = false }: {
  client: ComputeNodesClient;
  crumbs?: readonly string[];
  onAdd?: () => void;
  onFix?: () => void;
  embedded?: boolean;
}) {
  const nodes = useSectionResource((signal) => client.list({ signal }), "compute-nodes");
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const issueCount = nodes.data?.reduce((sum, node) => sum + node.issues.length, 0) ?? 0;

  const write = (run: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(null);
    run().then(() => { setPanel(null); nodes.reload(); }, (cause: unknown) => {
      console.warn("[compute] node change failed", cause instanceof Error ? cause.name : "UnknownError");
      setError(failure);
    }).finally(() => setBusy(false));
  };

  let body;
  if (!nodes.data) body = nodes.status === "error" ? <SectionError title="Computers unavailable" onRetry={nodes.reload} /> : <SectionLoading slow={nodes.slow} label="Loading computers" />;
  else if (nodes.data.length === 0) body = <EmptyState icon={Server} title="No computers yet" description="Add an old laptop, a server or a Pi." actions={onAdd ? <Button tone="studio" size="sm" onClick={onAdd}>Add a computer</Button> : undefined} />;
  else {
    body = nodes.data.map((node) => {
      const pill = nodeStatusPill(node);
      const open = panel?.nodeId === node.id ? panel.kind : null;
      return (
        <article key={node.id} className="cx-card" data-emphasis={open ? "strong" : undefined} data-dim={node.online ? undefined : "true"}
          data-testid="compute-node" aria-label={node.displayName}>
          <div className="cx-card-head">
            <div className="cx-name">
              <h2 className="cx-card-title">{node.displayName}</h2>
              <span className="cx-meta">{nodeSubtitle(node)}</span>
            </div>
            <span className="cx-spacer" />
            <span className="cx-chip">{nodeReachLabel(node)}</span>
            <Pill tone={pill.tone}>{pill.label}</Pill>
          </div>
          {node.capacity ? <div className="cx-chips">{capacityChips(node).map((chip) => <span key={chip} className="cx-chip">{chip}</span>)}</div> : <span className="cx-meta">No capacity sample yet.</span>}
          <div className="cx-card-head">
            <span className="cx-meta">{nodeFooter(node)}</span>
            <span className="cx-spacer" />
            <Button tone="studio" variant="secondary" size="sm" aria-expanded={open === "configure"} onClick={() => setPanel(open === "configure" ? null : { kind: "configure", nodeId: node.id })}>Configure</Button>
            <Button tone="studio" variant="secondary" size="sm" disabled={busy || !node.updateAvailable}
              title={node.updateAvailable ? `Install v${node.updateAvailable}; running sessions keep going.` : "Up to date"}
              onClick={() => write(() => client.update({ nodeId: node.id, requestUpdate: true, baseRevision: node.revision }), "Update didn't start. Try again.")}>Update</Button>
            <Button tone="studio" variant="secondary" size="sm" aria-expanded={open === "remove"} onClick={() => setPanel(open === "remove" ? null : { kind: "remove", nodeId: node.id })}>Remove</Button>
          </div>
          {open === "configure" ? <ConfigureForm node={node} busy={busy} onSave={(input) => write(() => client.update({ nodeId: node.id, ...input, baseRevision: node.revision }), "Couldn't save. Reload and try again.")} /> : null}
          {open === "remove" ? <RemoveForm node={node} busy={busy} onRemove={(confirmName) => write(() => client.remove({ nodeId: node.id, confirmName, baseRevision: node.revision }), "Couldn't remove it. Nothing changed.")} /> : null}
        </article>
      );
    });
  }

  return (
    <div className="cx-page" data-embedded={embedded ? "true" : undefined} data-testid="computers">
      <PageHero crumbs={crumbs} title={nodes.data ? `Computers (${nodes.data.length})` : "Computers"} subtitle="20% RAM kept free. Compute nodes are free."
        actions={(
          <>
            {issueCount > 0 && onFix ? <Button tone="studio" variant="secondary" size="sm" onClick={onFix}>Fix issues ({issueCount})</Button> : null}
            <Button tone="studio" variant="secondary" size="sm" onClick={nodes.reload}>Health check</Button>
            {onAdd ? <Button tone="studio" size="sm" onClick={onAdd}>+ Add</Button> : null}
          </>
        )} />
      {error ? <p role="alert" className="cx-meta">{error}</p> : null}
      {body}
      {nodes.data && nodes.data.length > 0 ? (
        <div className="cx-card" data-tone="muted"><div className="cx-card-head"><span className="cx-meta">Updates keep sessions. Remove revokes keys only.</span><span className="cx-spacer" /><InfoTip label="matrix-node updates hand running terminals over to the new version. Removing a computer never deletes its files, repos or transcripts." /></div></div>
      ) : null}
    </div>
  );
}
