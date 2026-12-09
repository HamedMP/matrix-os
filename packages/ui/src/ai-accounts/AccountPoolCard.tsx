import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  POOL_HARNESSES,
  type AccountPool,
  type PoolCandidate,
  type PoolHarness,
  type PoolLimitPolicy,
} from "@matrix-os/contracts/ai-accounts";
import { useProviderPoolObservations } from "./provider-observations.js";
import { HARNESS_LABELS } from "./harness-labels.js";
import { AccountQuotaList, type AccountObservation } from "./AccountQuotaList.js";
import { PoolConflictError, type AccountPoolClient } from "./pool-client.js";
import { PoolFallbackOrder } from "./PoolFallbackOrder.js";
import { Menu } from "../studio/shell/Menu.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { InfoTip } from "../studio/primitives/InfoTip.js";
import { Switch } from "../studio/primitives/Switch.js";
import { Ellipsis } from "lucide-react";

export const POOL_UNDO_MS = 5_000;
const POLICY_LABELS: Record<PoolLimitPolicy, string> = {
  ask: "Ask me", switch: "Switch account, same model", handoff: "Switch agent with a handoff",
};

const POLICY_HELP: Record<PoolLimitPolicy, string> = {
  ask: "Pause the agent and show the switch dialog.",
  switch: "Keep the full context and use the next account in the order below.",
  handoff: "Another harness continues from summary and diff.",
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
type PoolCardProps = {
  client: AccountPoolClient;
  observations?: Readonly<Record<string, AccountObservation>>;
};

export function AccountPoolCard(props: PoolCardProps) {
  const [harness, setHarness] = useState<PoolHarness>("claude");
  return <HarnessAccountPool key={harness} {...props} harness={harness} setHarness={setHarness} />;
}

function HarnessAccountPool({ client, observations, harness, setHarness }: PoolCardProps & {
  harness: PoolHarness;
  setHarness(harness: PoolHarness): void;
}) {
  const liveObservations = useProviderPoolObservations();
  const policyGroup = useId();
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
        <Menu label="Account pool settings" trigger={<IconButton icon={Ellipsis} label="Account pool settings" />}
          sections={[{ id: "harness", label: "Account pool · " + HARNESS_LABELS[harness], items: POOL_HARNESSES.map(id => ({
            id, label: HARNESS_LABELS[id], disabled: id === harness,
            onSelect: () => { flushRemoval(); setHarness(id); },
          })) }, ...(pool ? [{ id: "reset", items: [{
            id: "auto-continue", label: pool.autoContinue ? "Pause after a limit resets" : "Continue automatically after a reset",
            onSelect: () => void save(members, { autoContinue: !pool.autoContinue }),
          }] }] : [])]} />
      </header>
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
      <PoolFallbackOrder members={members} observations={observations ?? liveObservations}
        onReorder={next => void save(next)} onRemove={removeMember} />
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
        <div className="mx-pool__team-rule">
          <span className="inline-flex items-center gap-1">Shared team workers use team keys only.
            <InfoTip label="About team keys">Personal subscriptions are reserved for your own sessions.</InfoTip>
          </span>
          <Switch label="Shared team workers use team keys only." checked disabled onCheckedChange={() => {}} />
        </div>
      ) : null}
      </div>
    </section>
  );
}
