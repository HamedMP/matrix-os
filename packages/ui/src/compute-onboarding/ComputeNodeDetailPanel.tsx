import { useState } from "react";
import { Server } from "lucide-react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { ComputerDetailView, RemoveComputerDialog } from "../owned-computers/ComputerDetailView";
import { ComputerStatusPill } from "../owned-computers/ComputerStatusPill";
import { Pill } from "../studio/primitives/Pill";
import { ComputeNodeDetailBody, computeNodeFacts } from "./ComputeNodeDetail.js";

const RENAME_UNAVAILABLE = "Renaming a paired computer isn't available yet.";
const REMOVE_FAILED = "Couldn't remove it. Nothing changed.";

/**
 * A paired matrix-node machine's detail (Figma 3g.8 chevron) inside the shared ComputerDetailView: facts, live
 * readiness (87.2), Remove behind the typed-name confirm. The platform keeps no node rename yet, so Rename is
 * shown but off with a note.
 */
export function ComputeNodeDetailPanel({ node, at, client, onBack, onRemoved }: {
  node: ComputeNode;
  /** When the node list was read, for the last-seen age. */
  at: number;
  client: Pick<ComputeNodesClient, "readiness" | "remove">;
  onBack: () => void;
  /** After a confirmed removal: the host closes the detail and re-reads the list. */
  onRemoved: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const connection = node.online ? "connected" : node.lastSeenAt === null ? "connecting" : "offline";
  const confirmRemove = () => {
    setBusy(true);
    setFailure(null);
    client.remove({ nodeId: node.id, confirmName: node.displayName, baseRevision: node.revision }).then(
      () => { setConfirming(false); onRemoved(); },
      (cause: unknown) => {
        console.warn("[compute] node removal failed", cause instanceof Error ? cause.name : "UnknownError");
        setConfirming(false);
        setFailure(REMOVE_FAILED);
      },
    ).finally(() => setBusy(false));
  };
  return (
    <>
      <ComputerDetailView
        name={node.displayName}
        mark={<Server size={16} strokeWidth={1.75} />}
        statusSlot={node.issues.length > 0 ? <Pill tone="needs-you">Needs you</Pill> : <ComputerStatusPill status={connection} />}
        facts={computeNodeFacts(node, at)}
        onBack={onBack}
        renameUnavailable={RENAME_UNAVAILABLE}
        remove={{ onRequest: () => { setFailure(null); setConfirming(true); }, busy }}
        failure={failure}
      >
        <ComputeNodeDetailBody node={node} client={client} />
      </ComputerDetailView>
      <RemoveComputerDialog
        open={confirming}
        name={node.displayName}
        description="Matrix revokes this computer's key right away and stops placing work on it. Files and data stay on the machine itself."
        confirmByTypingName
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={confirmRemove}
      />
    </>
  );
}
