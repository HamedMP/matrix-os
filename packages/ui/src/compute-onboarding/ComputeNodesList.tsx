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

type PanelKind = "configure" | "remove";

/** An edit form seeded once from the node; remounted (by key) for each opening. */
function ConfigureForm({ initialName, initialKeepAwake, busy, onSave }: {
  initialName: string;
  initialKeepAwake: boolean;
  busy: boolean;
  onSave: (input: { displayName: string; keepAwakeOnAc: boolean }) => void;
}) {
  const [name, setName] = useState(initialName);
  const [keepAwake, setKeepAwake] = useState(initialKeepAwake);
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

function RemoveForm({ name, busy, onRemove }: { name: string; busy: boolean; onRemove: (confirmName: string) => void }) {
  const [typed, setTyped] = useState("");
  return (
    <div className="cx-stack cx-stack-tight" data-testid="remove-node">
      <p className="cx-meta">Revokes its key and stops matrix-node. Files, repos and transcripts on {name} stay. Type the name to confirm.</p>
      <div className="cx-actions">
        <Input tone="studio" aria-label="Type the computer name" placeholder={name} value={typed} maxLength={64} onChange={(event) => setTyped(event.target.value)} />
        <Button tone="studio" variant="destructive" size="sm" disabled={busy || typed !== name} onClick={() => onRemove(typed)}>Remove</Button>
      </div>
    </div>
  );
}

interface NodeActions {
  busy: boolean;
  onUpdate: (node: ComputeNode) => void;
  onSave: (node: ComputeNode, input: { displayName: string; keepAwakeOnAc: boolean }) => void;
  onRemove: (node: ComputeNode, confirmName: string) => void;
}

function NodeCard({ node, open, onToggle, actions }: { node: ComputeNode; open: PanelKind | null; onToggle: (kind: PanelKind) => void; actions: NodeActions }) {
  const pill = nodeStatusPill(node);
  return (
    <article className="cx-card" data-emphasis={open ? "strong" : undefined} data-dim={node.online ? undefined : "true"} data-testid="compute-node" aria-label={node.displayName}>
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
        <Button tone="studio" variant="secondary" size="sm" aria-expanded={open === "configure"} onClick={() => onToggle("configure")}>Configure</Button>
        <Button tone="studio" variant="secondary" size="sm" disabled={actions.busy || !node.updateAvailable}
          title={node.updateAvailable ? `Install v${node.updateAvailable}; running sessions keep going.` : "Up to date"} onClick={() => actions.onUpdate(node)}>Update</Button>
        <Button tone="studio" variant="secondary" size="sm" aria-expanded={open === "remove"} onClick={() => onToggle("remove")}>Remove</Button>
      </div>
      {open === "configure" ? <ConfigureForm key={node.revision} initialName={node.displayName} initialKeepAwake={node.keepAwakeOnAc} busy={actions.busy} onSave={(input) => actions.onSave(node, input)} /> : null}
      {open === "remove" ? <RemoveForm name={node.displayName} busy={actions.busy} onRemove={(confirmName) => actions.onRemove(node, confirmName)} /> : null}
    </article>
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
  const [panel, setPanel] = useState<{ kind: PanelKind; nodeId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = nodes.data;
  const issueCount = list?.reduce((sum, node) => sum + node.issues.length, 0) ?? 0;

  const write = (run: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(null);
    run().then(() => { setPanel(null); nodes.reload(); }, (cause: unknown) => {
      console.warn("[compute] node change failed", cause instanceof Error ? cause.name : "UnknownError");
      setError(failure);
    }).finally(() => setBusy(false));
  };
  const actions: NodeActions = {
    busy,
    onUpdate: (node) => write(() => client.update({ nodeId: node.id, requestUpdate: true, baseRevision: node.revision }), "Update didn't start. Try again."),
    onSave: (node, input) => write(() => client.update({ nodeId: node.id, ...input, baseRevision: node.revision }), "Couldn't save. Reload and try again."),
    onRemove: (node, confirmName) => write(() => client.remove({ nodeId: node.id, confirmName, baseRevision: node.revision }), "Couldn't remove it. Nothing changed."),
  };
  const toggle = (nodeId: string, kind: PanelKind) => setPanel((prev) => (prev?.nodeId === nodeId && prev.kind === kind ? null : { kind, nodeId }));

  return (
    <div className="cx-page ph-no-capture" data-embedded={embedded ? "true" : undefined} data-testid="computers">
      <PageHero crumbs={crumbs} title={list ? `Computers (${list.length})` : "Computers"} subtitle="20% RAM kept free. Compute nodes are free."
        actions={<HeaderActions issueCount={issueCount} onFix={onFix} onCheck={nodes.reload} onAdd={onAdd} />} />
      {error ? <p role="alert" className="cx-meta">{error}</p> : null}
      {list ? (
        <NodeCards list={list} panel={panel} onToggle={toggle} actions={actions} onAdd={onAdd} />
      ) : nodes.status === "error" ? <SectionError title="Computers unavailable" onRetry={nodes.reload} /> : <SectionLoading slow={nodes.slow} label="Loading computers" />}
    </div>
  );
}

function HeaderActions({ issueCount, onFix, onCheck, onAdd }: { issueCount: number; onFix?: () => void; onCheck: () => void; onAdd?: () => void }) {
  return (
    <>
      {issueCount > 0 && onFix ? <Button tone="studio" variant="secondary" size="sm" onClick={onFix}>Fix issues ({issueCount})</Button> : null}
      <Button tone="studio" variant="secondary" size="sm" onClick={onCheck}>Health check</Button>
      {onAdd ? <Button tone="studio" size="sm" onClick={onAdd}>+ Add</Button> : null}
    </>
  );
}

function NodeCards({ list, panel, onToggle, actions, onAdd }: {
  list: readonly ComputeNode[];
  panel: { kind: PanelKind; nodeId: string } | null;
  onToggle: (nodeId: string, kind: PanelKind) => void;
  actions: NodeActions;
  onAdd?: () => void;
}) {
  if (list.length === 0) {
    return <EmptyState icon={Server} title="No computers yet" description="Add an old laptop, a server or a Pi." actions={onAdd ? <Button tone="studio" size="sm" onClick={onAdd}>Add a computer</Button> : undefined} />;
  }
  return (
    <>
      {list.map((node) => <NodeCard key={node.id} node={node} open={panel?.nodeId === node.id ? panel.kind : null} onToggle={(kind) => onToggle(node.id, kind)} actions={actions} />)}
      <div className="cx-card" data-tone="muted"><div className="cx-card-head"><span className="cx-meta">Updates keep sessions. Remove revokes keys only.</span><span className="cx-spacer" /><InfoTip label="matrix-node updates hand running terminals over to the new version. Removing a computer never deletes its files, repos or transcripts." /></div></div>
    </>
  );
}
