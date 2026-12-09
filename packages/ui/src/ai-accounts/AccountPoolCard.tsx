import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  POOL_HARNESSES,
  type AccountPool,
  type PoolAccountKind,
  type PoolCandidate,
  type PoolHarness,
  type PoolLimitPolicy,
} from "@matrix-os/contracts/ai-accounts";
import { useProviderPoolObservations } from "./provider-observations.js";
import { HARNESS_LABELS } from "./harness-labels.js";
import { AccountQuotaList, type AccountObservation } from "./AccountQuotaList.js";
import { PoolConflictError, type AccountPoolClient } from "./pool-client.js";

export const POOL_UNDO_MS = 5_000;
const KIND_LABELS: Record<PoolAccountKind, string> = {
  personal_subscription: "Personal · manual only", team_seat: "Team seat", api_key: "API key", matrix_credit: "Matrix AI credit",
};
const POLICY_LABELS: Record<PoolLimitPolicy, string> = {
  ask: "Ask me", switch: "Switch account, same model", handoff: "Hand off to another harness",
};

const POLICY_HELP: Record<PoolLimitPolicy, string> = {
  ask: "Pause the agent and show the switch dialog.",
  switch: "Keeps the full context and uses the next eligible account.",
  handoff: "Another harness continues from a summary and diff.",
};

type Members = AccountPool["members"];
const toUpdate = (pool: AccountPool, members: Members, patch: Partial<Pick<AccountPool, "onLimit" | "autoContinue">> = {}) => ({
  harness: pool.harness,
  members: members.map(({ accountRef, label, provider, kind, enabled }) => ({ accountRef, label, provider, kind, enabled })),
  onLimit: patch.onLimit ?? pool.onLimit,
  autoContinue: patch.autoContinue ?? pool.autoContinue,
  baseRevision: pool.revision,
});

/**
 * Account pool (spec 2792 LC-18; Figma 34.11 3148:94294, 5.5 3063:19360):
 * accounts per harness in fallback order, the policy at a limit and
 * auto-continue. Reorder and policy apply at once and reconcile by revision;
 * a conflict keeps the owner's order with Keep mine / Use theirs. Removing
 * has a 5 s Undo.
 */
export function AccountPoolCard({ client, observations }: {
  client: AccountPoolClient;
  observations?: Readonly<Record<string, AccountObservation>>;
}) {
  const liveObservations = useProviderPoolObservations();
  const policyGroup = useId();
  const [harness, setHarness] = useState<PoolHarness>("claude");
  const [pool, setPool] = useState<AccountPool | null>(null);
  const [local, setLocal] = useState<Members | null>(null);
  const [candidates, setCandidates] = useState<PoolCandidate[]>([]);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; label: string } | null>(null);
  const removalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [next, options] = await Promise.all([client.get(harness, signal), client.candidates(harness, signal)]);
      if (signal?.aborted) return;
      setPool(next);
      setLocal(next.members);
      setCandidates(options);
      setConflict(false);
      setError(false);
    } catch (failure: unknown) {
      if (signal?.aborted) return;
      console.warn("[ai-accounts] pool unavailable", failure instanceof Error ? failure.name : typeof failure);
      setError(true);
    }
  }, [client, harness]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const save = async (members: Members, patch: Partial<Pick<AccountPool, "onLimit" | "autoContinue">> = {}, base = pool) => {
    if (!base) return;
    setLocal(members);
    setPool({ ...base, ...patch });
    try {
      const saved = await client.update(toUpdate(base, members, patch));
      setPool(saved);
      setLocal(saved.members);
      setConflict(false);
    } catch (failure: unknown) {
      if (failure instanceof PoolConflictError) { setConflict(true); return; }
      console.warn("[ai-accounts] pool save failed", failure instanceof Error ? failure.name : typeof failure);
      setError(true);
    }
  };

  const pendingRef = useRef<{ id: string; label: string } | null>(null);
  const flushRemoval = useCallback(() => {
    if (removalTimer.current) clearTimeout(removalTimer.current);
    removalTimer.current = null;
    const current = pendingRef.current;
    pendingRef.current = null;
    setPendingRemoval(null);
    if (!current) return;
    void client.remove(current.id).then(() => load(), (failure: unknown) => {
      console.warn("[ai-accounts] remove failed", failure instanceof Error ? failure.name : typeof failure);
      setError(true);
      void load();
    });
  }, [client, load]);

  useEffect(() => () => { if (removalTimer.current) clearTimeout(removalTimer.current); }, []);

  const members = (local ?? []).filter((member) => member.id !== pendingRemoval?.id);
  const removeMember = (member: Members[number]) => {
    flushRemoval();
    pendingRef.current = { id: member.id, label: member.label };
    setPendingRemoval(pendingRef.current);
    removalTimer.current = setTimeout(flushRemoval, POOL_UNDO_MS);
  };
  const move = (index: number, delta: number) => {
    const next = [...members];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item!);
    void save(next);
  };
  const keepMine = async () => {
    try {
      const theirs = await client.get(harness);
      await save(members, {}, theirs);
    } catch (failure: unknown) {
      console.warn("[ai-accounts] keep mine failed", failure instanceof Error ? failure.name : typeof failure);
      setError(true);
    }
  };
  const addable = candidates.filter((candidate) => !members.some((member) => member.accountRef === candidate.accountRef));

  return (
    <section className="mx-pool" aria-label="Account pool">
      <header className="mx-settings-card__head">
        <div>
          <h3 className="mx-settings-card__title">Agents &amp; accounts</h3>
          <p className="mx-settings-card__description">Bring your subscriptions · auto-switches on limit.</p>
        </div>
      </header>
      <div role="tablist" aria-label="Harness" className="mx-segmented mx-pool__harness">
        {POOL_HARNESSES.map((id) => (
          <button key={id} type="button" role="tab" aria-selected={harness === id} onClick={() => { flushRemoval(); setHarness(id); }}>{HARNESS_LABELS[id]}</button>
        ))}
      </div>
      {conflict ? (
        <p className="mx-pool__conflict" role="alert">
          Changed on another device.{" "}
          <button type="button" className="mx-button" onClick={() => void keepMine()}>Keep mine</button>{" "}
          <button type="button" className="mx-button" onClick={() => void load()}>Use theirs</button>
        </p>
      ) : null}
      {error ? <p className="mx-settings-error" role="alert">The account pool is unavailable right now. <button type="button" className="mx-button" onClick={() => void load()}>Retry</button></p> : null}
      {pool && members.length === 0 ? <p className="mx-pool__empty">No accounts for {HARNESS_LABELS[harness]} yet. Add one below.</p> : null}
      {pool && <AccountQuotaList members={members} observations={observations ?? liveObservations} onRemove={removeMember} onMove={move}
        candidates={members.length < 8 ? addable : []}
        onAdd={candidate => void save([...members, { ...candidate, id: crypto.randomUUID(), harness,
          position: members.length, enabled: true, autoSwitchTarget: candidate.kind !== "personal_subscription" }])} />}
      <div className="mx-settings-card mx-pool__rules">
      {pool && <fieldset className="mx-pool__policies">
        <legend>When a limit is hit mid-task</legend>
        {(Object.keys(POLICY_LABELS) as PoolLimitPolicy[]).map(id => <label key={id}>
          <input type="radio" name={policyGroup} checked={pool.onLimit === id}
            onChange={() => void save(members, { onLimit: id })} />
          <span>{POLICY_LABELS[id]}<small>{POLICY_HELP[id]}</small></span>
        </label>)}
      </fieldset>}
      <h4>Fallback order</h4>
      <ol className="mx-pool__list">
        {members.map((member, index) => (
          <li key={member.id} className="mx-pool__member">
            <span className="mx-pool__order" aria-hidden="true">{index + 1}</span>
            <span className="mx-pool__label">{member.label}<small>{KIND_LABELS[member.kind]}</small></span>
            <button type="button" className="mx-button mx-button--quiet" aria-label={`Move ${member.label} up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
            <button type="button" className="mx-button mx-button--quiet" aria-label={`Move ${member.label} down`} disabled={index === members.length - 1} onClick={() => move(index, 1)}>↓</button>
            <button type="button" className="mx-button mx-button--quiet" aria-label={`Remove ${member.label}`} onClick={() => removeMember(member)}>Remove</button>
          </li>
        ))}
      </ol>
      {pendingRemoval ? (
        <p className="mx-pool__undo" role="status">
          Removed {pendingRemoval.label}.{" "}
          <button type="button" className="mx-button" onClick={() => {
            if (removalTimer.current) clearTimeout(removalTimer.current);
            removalTimer.current = null;
            pendingRef.current = null;
            setPendingRemoval(null);
          }}>Undo</button>
        </p>
      ) : null}
      {pool ? (
        <details className="mx-pool__behavior">
          <summary>Behavior</summary>
          <label><input type="checkbox" checked={pool.autoContinue} onChange={(event) => void save(members, { autoContinue: event.target.checked })} /> Continue automatically when a limit resets</label>
          <p>Automatic switching only moves to team seats, API keys or Matrix AI credit. Personal subscriptions stay manual, and never run on shared team workers.</p>
        </details>
      ) : null}
      </div>
    </section>
  );
}
