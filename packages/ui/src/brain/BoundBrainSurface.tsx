import { useMemo } from "react";
import { STUDIO_MAX_COMPUTERS } from "@matrix-os/contracts/studio";
import { computerBindingKey, useComputerBinding, useComputerClient, type ComputerBinding } from "../computers/computer-binding.js";
import { BrainSurface, type BrainSurfaceProps } from "./BrainSurface.js";
import { createBrainClient } from "./brain-client.js";
import type { BrainPendingDraft } from "./brain-store.js";
import { indexedDbCaptureStorage, memoryCaptureStorage } from "./capture-queue.js";

// A runtime switch can remove every Studio tab. Keep pending drafts in this renderer,
// indexed by the exact vault and accessible only after its binding returns.
const drafts = new Map<string, BrainPendingDraft>();

function createBoundBrainClient(binding: ComputerBinding) {
  return createBrainClient({
    fetch: (path, { method, body, signal }) => {
      if (method !== "GET" && method !== "PUT" && method !== "POST" && method !== "PATCH" && method !== "DELETE") {
        throw new TypeError("Unsupported Brain request method");
      }
      const payload: unknown = body === undefined ? undefined : JSON.parse(body);
      return binding.request(path, { method, body: payload, signal, expectedTarget: true, timeoutMs: 40_000 });
    },
    openStream: (path, signal) => binding.request(path, { signal, expectedTarget: true, timeoutMs: 10 * 60_000 }),
  });
}

/** Studio vaults follow the authenticated host selection, including its connection generation. */
export function BoundBrainSurface(props: Omit<BrainSurfaceProps, "client" | "computerName" | "captureStorage" | "draftRecovery">) {
  const state = useComputerBinding();
  const client = useComputerClient("brain-vault", createBoundBrainClient);
  const binding = state.status === "bound" && !state.binding.signal.aborted ? state.binding : null;
  const target = binding?.target;
  const vault = target ? JSON.stringify([target.ownerId, target.machineId, target.runtimeSlot]) : null;
  // The legacy queue has no verified destination. Only replay this vault's captures.
  const captureStorage = useMemo(() => vault ? indexedDbCaptureStorage(vault) ?? memoryCaptureStorage() : undefined, [vault]);
  const draftRecovery = useMemo(() => vault ? {
    load: () => drafts.get(vault),
    save(pending: BrainPendingDraft | undefined) {
      drafts.delete(vault);
      if (pending) drafts.set(vault, pending);
      if (drafts.size > STUDIO_MAX_COMPUTERS) drafts.delete(drafts.keys().next().value!);
    },
  } : undefined, [vault]);
  if (!client || !binding) {
    const connecting = state.status === "connecting";
    return <div className="mxb-root mxb-root--studio ph-no-capture" aria-busy={connecting}>
      <div className="mxb-empty" role="status">
        <p className="mxb-empty__body">{connecting ? "Connecting to Brain…" : "Brain couldn't connect to this computer."}</p>
      </div>
    </div>;
  }
  return <BrainSurface key={computerBindingKey(binding)} client={client} computerName="this computer"
    captureStorage={captureStorage} draftRecovery={draftRecovery} {...props} />;
}
