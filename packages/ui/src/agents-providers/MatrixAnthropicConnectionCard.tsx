import { useAccountTarget, type ReportAccountTarget } from "./studio-account-target.js";
import { randomUUID } from "../random-uuid.js";
import type { MatrixOpenAiConnection } from "@matrix-os/contracts";
import type { MatrixOpenAiConnectionClient } from "./matrix-openai-connection-client.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MatrixAnthropicConnectSchema, type MatrixAnthropicConnection, type MatrixAnthropicDisconnect } from "@matrix-os/contracts";
import type { MatrixAnthropicConnectionClient } from "./matrix-anthropic-connection-client.js";

import { InfoTip } from "../studio/primitives/InfoTip.js";

const OWNER_PERMISSION = "Only this computer’s owner can manage connections.";

type ApiConnection = MatrixAnthropicConnection | MatrixOpenAiConnection;
type ApiClient = MatrixAnthropicConnectionClient | MatrixOpenAiConnectionClient;
const ACTION_ERROR = "Claude connection could not be updated. Check again.";
const STATE_LABEL: Record<MatrixAnthropicConnection["state"], string> = {
  unsupported: "Unavailable", read_only: "Read only", disconnected: "Not connected",
  auth_required: "Reconnect required", refresh_required: "Check connection", ready: "Connected", unavailable: "Unavailable",
};

type ConnectionObservation = {
  observationSequence: number; projection: ApiConnection | null | undefined;
};

function acceptsResponse(value: ApiConnection, issuedSequence: number, current: ConnectionObservation): boolean {
  // A later observation wins an equal revision (including source replacement).
  // A committed mutation may still advance an older snapshot seen in flight.
  if (issuedSequence !== current.observationSequence) {
    return !!current.projection && value.revision > current.projection.revision;
  }
  return !current.projection || value.revision >= current.projection.revision;
}

function sameAuthority(left: ApiConnection | null | undefined, right: ApiConnection): boolean {
  return left?.revision === right.revision && left.credentialGeneration === right.credentialGeneration
    && left.sourceCredentialGeneration === right.sourceCredentialGeneration;
}

/** Matrix-only API connection; native Claude Code login and credential removal remain independent. */
export function MatrixAnthropicConnectionCard({ actionRef, client, initialStatus, disabled, readOnly, pageShowsReadOnlyNotice = false, refreshRevision = 0, provider = "anthropic", onChanged }: {
  actionRef?: ReportAccountTarget;
  client?: ApiClient; initialStatus?: ApiConnection | null;
  disabled: boolean; readOnly: boolean; pageShowsReadOnlyNotice?: boolean; refreshRevision?: number; provider?: "anthropic" | "openai"; onChanged(): void;
}) {
  const labelName = provider === "openai" ? "OpenAI" : "Claude";
  const vendorName = provider === "openai" ? "OpenAI" : "Anthropic";
  const [observation, setObservation] = useState({ client, projection: initialStatus, sequence: 0 });
  if (observation.client !== client || observation.projection !== initialStatus) {
    setObservation({ client, projection: initialStatus, sequence: observation.sequence + 1 });
  }
  const [receipt, setReceipt] = useState<{ client: ApiClient; status: ApiConnection | null;
    observationSequence: number } | null>(null);
  const [error, setError] = useState<ApiClient | null>(null);
  const [active, setActive] = useState<ApiClient | null>(null);
  const [form, setForm] = useState<{ client: ApiClient; apiKey: string } | null>(null);
  const scope = useRef<{ client: ApiClient; lifetime: AbortController; revision: number; pending: boolean } & ConnectionObservation | null>(null);
  const lastAttempt = useRef<{ client: ApiClient; kind: string; revision: number; generation: string | null; apiKey: string; id: string } | null>(null);
  // Only a new canonical projection is an observation; requesting a refresh
  // must not discard an accepted receipt. null never permits probing.
  const status = receipt?.client === client && receipt?.observationSequence === observation.sequence ? receipt?.status : initialStatus ?? null;
  const busy = Boolean(client && active === client);
  const keyForm = client && form?.client === client ? form : null;
  const connectionReadOnly = readOnly || status?.state === "read_only";
  const blocked = disabled || busy || connectionReadOnly;

  useLayoutEffect(() => {
    if (!client) return;
    const current = { client, lifetime: new AbortController(), revision: 0, pending: false, observationSequence: 0, projection: undefined as ApiConnection | null | undefined };
    scope.current = current; lastAttempt.current = null; setForm(null);
    return () => {
      current.lifetime.abort();
      if (scope.current === current) { scope.current = null; lastAttempt.current = null; }
    };
  }, [client]);

  useLayoutEffect(() => {
    const current = scope.current;
    if (current && current.client === client) {
      current.observationSequence = observation.sequence;
      current.projection = observation.projection;
    }
  }, [client, observation]);

  useEffect(() => {
    const current = scope.current;
    if (initialStatus !== undefined || !client || !current || current.client !== client || current.pending) return;
    const controller = new AbortController(); const revision = ++current.revision;
    const issuedSequence = current.observationSequence;
    const signal = AbortSignal.any([controller.signal, current.lifetime.signal]);
    void client.status(signal).then(value => {
      if (signal.aborted || scope.current !== current || revision !== current.revision) return;
      if (acceptsResponse(value, issuedSequence, current)) {
        setReceipt({ client, status: value, observationSequence: current.observationSequence });
      }
      setError(null);
    }).catch(caught => {
      console.warn("[matrix-connection] Status unavailable:", caught instanceof Error ? caught.name : typeof caught);
      if (!signal.aborted && scope.current === current && revision === current.revision) setError(client);
    });
    return () => controller.abort();
  }, [client, initialStatus, refreshRevision]);

  async function act(kind: "connect" | "refresh" | "disconnect") {
    const current = scope.current;
    if (!client || !current || current.client !== client || current.lifetime.signal.aborted || current.pending
      || blocked || !status || !status.actions.includes(kind)) return;
    const apiKey = kind === "connect" ? keyForm?.apiKey ?? "" : "";
    const previous = lastAttempt.current;
    const same = previous?.client === client && previous.kind === kind && previous.revision === status.revision
      && previous.generation === status.credentialGeneration && previous.apiKey === apiKey;
    const intent: MatrixAnthropicDisconnect = { expectedRevision: status.revision,
      expectedCredentialGeneration: status.credentialGeneration, idempotencyKey: same ? previous.id : randomUUID() };
    const connect = kind === "connect" ? MatrixAnthropicConnectSchema.safeParse({ ...intent, apiKey }) : null;
    if (kind === "connect" && !connect?.success) return;
    lastAttempt.current = { client, kind, revision: status.revision, generation: status.credentialGeneration, apiKey, id: intent.idempotencyKey };
    const revision = ++current.revision; const issuedSequence = current.observationSequence; current.pending = true;
    setActive(client); setError(null);
    try {
      const value = kind === "connect" && connect?.success ? await client.connect(connect.data, current.lifetime.signal)
        : kind === "disconnect" ? await client.disconnect(intent, current.lifetime.signal)
          : await client.refresh(intent, current.lifetime.signal);
      if (current.lifetime.signal.aborted || scope.current !== current || revision !== current.revision) return;
      if (acceptsResponse(value, issuedSequence, current)) {
        setReceipt({ client, status: value, observationSequence: current.observationSequence });
      }
      setForm(null); lastAttempt.current = null;
      onChanged();
    } catch (caught) {
      console.warn("[matrix-connection] Action unavailable:", caught instanceof Error ? caught.name : typeof caught);
      if (!current.lifetime.signal.aborted && scope.current === current && revision === current.revision) {
        setError(client);
        // Every lost mutation response may conceal publication. Connect's
        // rejected discovery preserves the prior source; refresh failure must
        // withdraw readiness while its current authority is reconciled.
        if (kind !== "connect") {
          if (current.observationSequence === issuedSequence || sameAuthority(current.projection, status)) {
            setReceipt({ client, status: null, observationSequence: current.observationSequence });
          }
          onChanged();
        }
        try {
          const reconciliationSequence = current.observationSequence;
          const value = await client.status(current.lifetime.signal);
          if (!current.lifetime.signal.aborted && scope.current === current && revision === current.revision) {
            if (!acceptsResponse(value, reconciliationSequence, current)) return;
            setReceipt({ client, status: value, observationSequence: current.observationSequence });
            if (value.revision !== status.revision || value.credentialGeneration !== status.credentialGeneration
              || value.sourceCredentialGeneration !== status.sourceCredentialGeneration) {
              lastAttempt.current = null;
              if (kind === "connect") onChanged();
            }
          }
        } catch (statusError) {
          console.warn("[matrix-connection] Reconciliation unavailable:", statusError instanceof Error ? statusError.name : typeof statusError);
        }
      }
    } finally {
      if (scope.current === current && revision === current.revision) { current.pending = false; setActive(null); }
    }
  }

  const targetRef = useAccountTarget(`${status?.enabled ? "Manage" : "Add"} ${vendorName} API key`, actionRef);
  const label = busy ? "Updating connection…" : status ? STATE_LABEL[status.state]
    : client && initialStatus === undefined && error !== client ? "Checking connection…" : "Unavailable";
  return <article className="matrix-ap-subscription" aria-label={`${labelName} API connection`}
    aria-description={connectionReadOnly ? OWNER_PERMISSION : undefined} aria-busy={busy ? "true" : undefined}>
    <div className="matrix-ap-subscription-head"><strong>{provider === "openai" ? "OpenAI API" : "Claude · Anthropic API"}</strong>
      {connectionReadOnly && !pageShowsReadOnlyNotice && (
        <InfoTip label={`About ${labelName} connection permissions`}>{OWNER_PERMISSION}</InfoTip>
      )}
      <span className="matrix-ap-status-chip" data-state={status?.state === "ready" ? "ready" : "attention"}><i aria-hidden="true"/>{label}</span>
    </div>
    <p className="matrix-ap-help">Billed by {vendorName}, separate from subscriptions and Matrix credit.</p>
    {status?.state === "ready" ? <p className="matrix-ap-help">{status.supports.rootChat && status.supports.recipeBots
      ? "Available for chats and rabbits on this computer." : status.supports.rootChat
        ? "Available for chats on this computer." : status.supports.recipeBots
          ? "Available for rabbits on this computer." : "Connection saved. Model execution is unavailable on this computer."}</p> : null}
    {!client || status?.state === "unsupported" ? <p className="matrix-ap-help">Update this computer to check for {labelName} API support.</p> : null}
    {error === client && client ? <p className="matrix-ap-help" role="alert">{provider === "openai" ? "Connection could not be updated. Check again." : ACTION_ERROR}</p> : null}
    {keyForm && !readOnly ? <form className="matrix-ap-key-form" onSubmit={event => { event.preventDefault(); void act("connect"); }}>
      <label className="matrix-ap-field"><span>{vendorName} API key</span>
        <input type="password" autoComplete="off" ref={blocked ? undefined : targetRef} spellCheck={false} maxLength={4096} value={keyForm.apiKey} disabled={blocked}
          onChange={event => setForm({ client: keyForm.client, apiKey: event.target.value })}/>
      </label>
      <div className="matrix-ap-workflow-actions matrix-ap-subscription-actions">
        <button type="submit" className="matrix-ap-button matrix-ap-button-primary" disabled={blocked || !status?.actions.includes("connect")
          || !MatrixAnthropicConnectSchema.safeParse({ expectedRevision: status.revision, expectedCredentialGeneration: status.credentialGeneration,
            idempotencyKey: "validation", apiKey: keyForm.apiKey }).success}>Connect {labelName}</button>
        <button type="button" className="matrix-ap-button" disabled={busy} onClick={() => { setForm(null); lastAttempt.current = null; }}>Cancel</button>
      </div>
    </form> : client && !readOnly && status?.state !== "read_only" ? <div className="matrix-ap-workflow-actions matrix-ap-subscription-actions">
      {status?.actions.includes("connect") ? <button ref={blocked ? undefined : targetRef} type="button" className="matrix-ap-button" disabled={blocked}
        onClick={() => setForm({ client, apiKey: "" })}>{status.enabled ? "Change API key" : `Connect ${labelName}`}</button> : null}
      {status?.actions.includes("refresh") ? <button type="button" className="matrix-ap-button" disabled={blocked} onClick={() => void act("refresh")}>Check {labelName} connection</button> : null}
      {status?.actions.includes("disconnect") ? <button type="button" className="matrix-ap-button" disabled={blocked} onClick={() => void act("disconnect")}>Disconnect {labelName}</button> : null}
    </div> : null}
  </article>;
}
