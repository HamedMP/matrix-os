import { useAccountTarget, type ReportAccountTarget } from "./studio-account-target.js";
import { useEffect, useRef, useState } from "react";
import type { LocalChatgptPlanClient, LocalChatgptPlanStatus } from "./local-chatgpt-plan-client.js";

const ACTION_ERROR = "Couldn’t update the ChatGPT connection.";
const REVOKE_ERROR = "Saving could not be confirmed. Retry turning background access off before restarting the app.";

/** This source is independent of the selected Computer's native Codex/API-key accounts. */
export function LocalChatgptSubscription({ actionRef, client, disabled, readOnly, refreshRevision = 0, onChanged }: {
  actionRef?: ReportAccountTarget;
  client?: LocalChatgptPlanClient; disabled: boolean; readOnly: boolean; refreshRevision?: number; onChanged(): void;
}) {
  const [retryRevision, setRetryRevision] = useState(0);
  const [receipt, setReceipt] = useState<{ client: LocalChatgptPlanClient; status: LocalChatgptPlanStatus } | null>(null);
  const [error, setError] = useState<{ client: LocalChatgptPlanClient; text: string; recovery?: boolean } | null>(null);
  // A read or model refresh cannot confirm persistence of a failed downgrade.
  const [pendingRevocation, setPendingRevocation] = useState<{ client: LocalChatgptPlanClient; accountId: string } | null>(null);
  const [active, setActive] = useState<{ client: LocalChatgptPlanClient; kind: "connect" | "action" } | null>(null);
  const scope = useRef<{ client: LocalChatgptPlanClient; lifetime: AbortController; revision: number; pending: boolean } | null>(null);
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; }, [onChanged]);
  const status = receipt && receipt.client === client ? receipt.status : null;
  const background = status?.grant.background ?? false;
  const busy = active?.client === client && !!client;
  const connecting = status?.state === "connecting" || busy && active?.kind === "connect";

  useEffect(() => {
    if (!client) return;
    const lifetime = new AbortController();
    const current = { client, lifetime, revision: 0, pending: false }; scope.current = current;
    setPendingRevocation(previous => previous?.client === client ? previous : null);
    return () => { lifetime.abort(); if (scope.current === current) scope.current = null; };
  }, [client]);

  // The existing Settings check retries local IPC too. Keep status reads separate
  // from the client lifetime so refreshing cannot cancel or supersede a mutation.
  useEffect(() => {
    const current = scope.current;
    if (!client || !current || current.client !== client || current.pending) return;
    const controller = new AbortController();
    const revision = ++current.revision;
    const read = async () => {
      try {
        const value = await client.status(AbortSignal.any([controller.signal, current.lifetime.signal]));
        if (controller.signal.aborted || current.lifetime.signal.aborted || scope.current !== current || current.revision !== revision) return;
        setReceipt({ client, status: value });
        setPendingRevocation(previous => previous?.client === client && previous.accountId === value.account?.id ? previous : null);
        setError(null);
      } catch (caught) {
        console.warn("[chatgpt-plan] Status unavailable:", caught instanceof Error ? caught.name : typeof caught);
        if (!controller.signal.aborted && !current.lifetime.signal.aborted && scope.current === current && current.revision === revision) setError({ client, text: ACTION_ERROR });
      }
    };
    void read();
    return () => controller.abort();
  }, [client, refreshRevision, retryRevision]);

  // Connect may return an in-progress receipt. Poll only during that transition
  // or while its authenticated device is registering; ordinary popup opens do
  // not restart model discovery or inference.
  const awaitingDevice = status?.state === "connecting" || status?.state === "connected" && !status.bridgeConnected && !status.bridgeFailure;
  useEffect(() => {
    const current = scope.current;
    if (!client || !current || current.client !== client || !awaitingDevice || busy) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const expires = Date.now() + 5 * 60_000;
    const read = async () => {
      const revision = current.revision;
      try {
        const value = await client.status(current.lifetime.signal);
        if (stopped || current.lifetime.signal.aborted || scope.current !== current || revision !== current.revision) return;
        setReceipt({ client, status: value });
        setPendingRevocation(previous => previous?.client === client && previous.accountId === value.account?.id ? previous : null);
        if (value.bridgeConnected) setError(previous => previous?.client === client && previous.recovery ? null : previous);
        if (value.state === "connecting" || value.state === "connected" && !value.bridgeConnected && !value.bridgeFailure) {
          if (Date.now() < expires) timer = setTimeout(() => void read(), 1500);
          else setError({client, text: "Connection is taking longer than expected."});
        } else changed.current();
      } catch (caught) {
        console.warn("[chatgpt-plan] Connection check unavailable:", caught instanceof Error ? caught.name : typeof caught);
        if (!stopped && scope.current === current && !current.lifetime.signal.aborted && current.revision === revision) setError({ client, text: ACTION_ERROR });
      }
    };
    timer = setTimeout(() => void read(), 1500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [client, awaitingDevice, busy, refreshRevision, retryRevision]);

  async function act(action: (signal: AbortSignal) => Promise<LocalChatgptPlanStatus>, kind: "connect" | "action" | "cancel" | "rebind" | "grant" = "action") {
    const current = scope.current;
    if (!client || !current || current.client !== client || current.lifetime.signal.aborted || current.pending && kind !== "cancel" || disabled || readOnly) return;
    const revision = ++current.revision; current.pending = true;
    setActive({ client, kind: kind === "connect" ? "connect" : "action" });
    setError(null);
    try {
      const value = await action(current.lifetime.signal);
      if (current.lifetime.signal.aborted || scope.current !== current || current.revision !== revision) return;
      setReceipt({ client, status: value });
      setPendingRevocation(previous => kind !== "grant" && previous?.client === client && previous.accountId === value.account?.id ? previous : null);
      setError(null);
      onChanged();
    } catch (caught) {
      console.warn("[chatgpt-plan] Action unavailable:", caught instanceof Error ? caught.name : typeof caught);
      if (current.lifetime.signal.aborted || scope.current !== current || current.revision !== revision) return;
      setError({ client, text: ACTION_ERROR, recovery: kind === "rebind" });
      if (kind === "grant" && status?.account) setPendingRevocation({ client, accountId: status.account.id });
      // The write may have committed despite a failed acknowledgement. Read its
      // accepted state once; never replay replacement or permission mutations.
      if (kind === "rebind" || kind === "grant") {
        try {
          const value = await client.status(current.lifetime.signal);
          if (current.lifetime.signal.aborted || scope.current !== current || current.revision !== revision) return;
          setReceipt({ client, status: value });
          setPendingRevocation(previous => previous?.client === client && previous.accountId === value.account?.id ? previous : null);
          if (kind === "grant") onChanged();
          if (kind === "rebind" && value.bridgeConnected) { setError(null); onChanged(); }
        } catch (statusError) {
          console.warn("[chatgpt-plan] Recovery status unavailable:", statusError instanceof Error ? statusError.name : typeof statusError);
          // Preserve the safe error and let the existing Settings refresh retry.
        }
      }
    } finally {
      if (scope.current === current && current.revision === revision) { current.pending = false; setActive(null); }
    }
  }
  const connected = status?.state === "connected" && !!status.account;
  const blocked = disabled || readOnly || busy;
  const targetRef = useAccountTarget(connected ? "Manage ChatGPT connection" : "Connect ChatGPT", actionRef);
  const revocationUnconfirmed = !!status?.grantSaveUnconfirmed || !!pendingRevocation && pendingRevocation.client === client && pendingRevocation.accountId === status?.account?.id;
  const retryRevocation = revocationUnconfirmed;
  const errorText = revocationUnconfirmed ? REVOKE_ERROR : error?.client === client ? error?.text : undefined;
  const canRevokeBackground = !!status?.account && (status.grant.background || retryRevocation);
  const label = !client ? "Unavailable on this surface" : !status ? error && error.client === client ? "Unavailable" : "Checking connection…"
    : connecting ? "Connecting" : connected ? "Connected on this device" : "Not connected";
  return <article className="matrix-ap-subscription" aria-label="ChatGPT subscription"
    ref={connected && !blocked && status.grant.enabled && !(status.bridgeFailure === "device_conflict" && client?.rebind) ? targetRef : undefined} tabIndex={connected && actionRef ? -1 : undefined}>
    <div className="matrix-ap-subscription-head"><strong>Codex · ChatGPT subscription</strong>
      <span className="matrix-ap-status-chip" data-state={connected ? "ready" : "attention"}><i aria-hidden="true"/>{label}</span>
    </div>
    <p className="matrix-ap-help">Use your ChatGPT plan for chats and rabbits while this device is connected.</p>
    {!client ? <p className="matrix-ap-help">Available in Electron Desktop on your personal device. Native Codex login and API keys are managed separately.</p> : null}
    {connected ? <><p className="matrix-ap-help">{status.account!.label}</p>
      <p className="matrix-ap-help">{status.bridgeConnected ? !status.models.length ? "No subscription models are available. Check subscription models." : status.grant.enabled ? "Available for chats and interactive rabbits on this computer." : "Reconnect ChatGPT to resume chats and interactive rabbits on this computer." : status.bridgeFailure === "device_conflict" ? "Another device is connected to this computer. Using this device will replace that connection and stop its active chat and rabbit requests." : "Device connection to this computer is unavailable. New chat and rabbit requests cannot start."}</p>
    </> : null}
    {status?.revocation === "unconfirmed" ? <p className="matrix-ap-help" role="status">Local access stopped. Provider sign-out could not be confirmed; check your ChatGPT connected apps.</p> : null}
    {errorText ? <>
      <p className="matrix-ap-help" role="alert">{errorText}</p>
      {!revocationUnconfirmed && <button className="matrix-ap-button" type="button" aria-label="Retry connection check"
        disabled={disabled || busy} onClick={() => setRetryRevision(value => value + 1)}>Retry</button>}
    </> : null}
    {client && !readOnly ? <div className="matrix-ap-workflow-actions matrix-ap-subscription-actions">
      {connecting ? <button className="matrix-ap-button" type="button" disabled={disabled || readOnly} onClick={() => void act(signal => client.cancel(signal), "cancel")}>Cancel ChatGPT connection</button>
        : !connected ? <button ref={status && !blocked ? targetRef : undefined} type="button" className="matrix-ap-button" disabled={blocked || !status} onClick={() => void act(signal => client.connect({ purpose: "personal_local" }, signal), "connect")}>Continue with ChatGPT</button>
        : <>
          {status.bridgeFailure === "device_conflict" && client.rebind ? <button ref={blocked ? undefined : targetRef} className="matrix-ap-button" type="button" disabled={blocked} onClick={() => void act(signal => client.rebind!({ purpose: "replace_device" }, signal), "rebind")}>Use this device</button> : null}
          {!status.grant.enabled ? <button ref={blocked || (status.bridgeFailure === "device_conflict" && client.rebind) ? undefined : targetRef} className="matrix-ap-button" type="button" disabled={blocked} onClick={() => void act(signal => client.connect({ purpose: "personal_local" }, signal), "connect")}>Reconnect ChatGPT</button> : null}
          {!status.models.length ? <button className="matrix-ap-button" type="button" disabled={blocked} onClick={() => void act(signal => client.refreshModels(signal))}>Check subscription models</button> : null}
          <button className="matrix-ap-button" type="button" disabled={blocked} onClick={() => void act(signal => client.disconnect(signal))}>Disconnect ChatGPT</button>
        </>}
    </div> : null}
    {client && status?.account ? <section className="matrix-ap-workflow" aria-label="Scheduled rabbit tasks">
      <p className="matrix-ap-help">Approve schedules in Chat. No Settings switch is required.</p>
      <p className="matrix-ap-help">Each approval is limited to the task, rabbit, account and this computer. Pause or archive it in Schedules. Your connected device must stay available.</p>
      {background ? <p className="matrix-ap-help">General background access is currently enabled on this computer.</p> : null}
      {!readOnly && canRevokeBackground ? <button type="button" className="matrix-ap-button" disabled={blocked}
        onClick={() => void act(signal => client.setGrant({ enabled: status.grant.enabled, background: false,
          accountId: status.account!.id, baseRevision: status.grant.revision }, signal), "grant")}>
        Revoke background access
      </button> : null}
    </section> : null}
    {readOnly ? <p className="matrix-ap-help">Only this computer’s owner can manage rabbit connections.</p> : null}
  </article>;
}
