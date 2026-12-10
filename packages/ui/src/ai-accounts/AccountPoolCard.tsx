import { useCallback, useContext, useEffect, useId, useRef, useState, type Ref } from "react";
import {
  POOL_HARNESSES,
  type AccountPool,
  type PoolCandidate,
  type PoolHarness,
} from "@matrix-os/contracts/ai-accounts";
import { useProviderPoolObservations, useProviderSnapshot } from "./provider-observations.js";
import { AccountPoolTargetContext } from "./account-pool-navigation.js";
import { AccountsOverview } from "./AccountsOverview.js";
import { InfoTip } from "../studio/primitives/InfoTip.js";
import { Button } from "../Button.js";
import { HARNESS_LABELS } from "./harness-labels.js";
import { AccountQuotaList, type AccountObservation } from "./AccountQuotaList.js";
import { PoolConflictError, type AccountPoolClient } from "./pool-client.js";
import { PoolFallbackOrder, type ObservedLimit } from "./PoolFallbackOrder.js";
import { Menu } from "../studio/shell/Menu.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { Switch } from "../studio/primitives/Switch.js";
import { ChevronDown, Ellipsis, Plus } from "lucide-react";
import { RadioGroup, RadioGroupItem } from "../RadioGroup.js";

type LimitPolicy = AccountPool["onLimit"];
const LIMIT_CHOICES: ReadonlyArray<{ value: LimitPolicy; label: string; description: string; switching?: boolean }> = [
  { value: "ask", label: "Ask me", description: "Pause the agent and show the switch dialog." },
  { value: "switch", label: "Switch account, same model", description: "Keeps the full context; next account in the order below.", switching: true },
  { value: "handoff", label: "Switch agent with a handoff", description: "Another harness continues from summary and diff.", switching: true },
];

/**
 * WS-15 5.5 contract (requests/ws15-mid-task-account-switch.md): an onLimit saved without `midTaskAutoSwitch` is a
 * new-run policy, so mid-task it still asks.
 */
const midTaskChoice = (pool: AccountPool): LimitPolicy => pool.midTaskAutoSwitch === true ? pool.onLimit : "ask";

/**
 * Choosing a switching option is the explicit consent; asking clears it. Consent is written only to a gateway that
 * reports it (an older one rejects the field).
 */
function midTaskPatch(pool: AccountPool, choice: LimitPolicy): PoolPatch {
  if (choice !== "ask") return { onLimit: choice, midTaskAutoSwitch: true };
  return { onLimit: "ask", ...(typeof pool.midTaskAutoSwitch === "boolean" ? { midTaskAutoSwitch: false } : {}) };
}

/** t14m 5.5: Claude's accounts share one instance, so a same-model switch waits for per-account Claude instances. */
const SHARED_INSTANCE_HARNESSES: ReadonlySet<PoolHarness> = new Set(["claude"]);
/** t14m 5.5: Matrix can't detect these harnesses' limits yet, so a switching choice can't trigger from them. */
const UNDETECTED_LIMIT_HARNESSES: ReadonlySet<PoolHarness> = new Set(["opencode", "pi"]);

/** The (i) tip for a switching choice on this harness (WS-5 executor rules: team seats can't be verified). */
function switchingTip(choice: LimitPolicy, harness: PoolHarness): string {
  const name = HARNESS_LABELS[harness];
  if (choice === "switch" && SHARED_INSTANCE_HARNESSES.has(harness)) {
    return `${name} accounts share one instance today, so the same model can't continue on another account yet. Team seats aren't eligible.`;
  }
  const undetected = UNDETECTED_LIMIT_HARNESSES.has(harness) ? ` Matrix can't detect ${name} limits yet, so this applies once it can.` : "";
  return choice === "switch"
    ? `Continues in a fresh run on the next eligible account in the order below. Team seats aren't eligible.${undetected}`
    : `Another harness with an eligible account continues in a fresh run from a summary and the diff. Team seats aren't eligible.${undetected}`;
}

/**
 * Figma 5.5 'When a limit is hit mid-task' (t14m: on the Accounts card, wired to the pool's onLimit; Ask me is the
 * default, so auto-switch stays opt-in). The pool list below is the fallback order. The switching choices stay Coming
 * soon until the host has a production continuation path (`available`); then they are per harness.
 */
function LimitChoice({ value, harness, available, onChange }: {
  value: LimitPolicy; harness: PoolHarness; available: boolean; onChange(value: LimitPolicy): void;
}) {
  const titleId = useId();
  return (
    <div className="mx-limit-choice">
      <div className="mx-limit-choice__head">
        <span id={titleId}>When a limit is hit mid-task</span>
        {/* Scrolls within Settings instead of a hash link, which would change the shell's URL. */}
        <button type="button" className="mx-limit-choice__link"
          onClick={() => document.getElementById(POOL_ORDER_ID)?.scrollIntoView({ block: "start",
            behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}>
          Fallback order
        </button>
      </div>
      <RadioGroup aria-labelledby={titleId} value={value} onValueChange={(next) => onChange(next as LimitPolicy)}>
        {LIMIT_CHOICES.map((choice) => {
          const id = `${titleId}-${choice.value}`;
          const comingSoon = choice.switching === true && !available;
          const notYet = available && choice.value === "switch" && SHARED_INSTANCE_HARNESSES.has(harness);
          return (
            <div key={choice.value} className="mx-limit-choice__option" data-disabled={comingSoon || notYet ? "" : undefined}>
              <RadioGroupItem tone="studio" id={id} value={choice.value} disabled={comingSoon || notYet}
                aria-labelledby={`${id}-label`} aria-describedby={`${id}-description`} />
              <label htmlFor={id}>
                <strong id={`${id}-label`}>{choice.label}</strong>
                <small id={`${id}-description`}>{choice.description}</small>
              </label>
              {notYet ? <span className="mx-limit-choice__tag">Not available yet</span> : null}
              {comingSoon ? (
                <InfoTip label={`About ${choice.label} (coming soon)`}>Coming soon. Today a limit pauses the run and offers to resume on another account.</InfoTip>
              ) : choice.switching ? (
                <InfoTip label={`About ${choice.label}`}>{switchingTip(choice.value, harness)}</InfoTip>
              ) : null}
            </div>
          );
        })}
      </RadioGroup>
    </div>
  );
}

const POOL_ORDER_ID = "account-pool-order";

export const POOL_UNDO_MS = 5_000;

type Members = AccountPool["members"];
type PoolPatch = Partial<Pick<AccountPool, "onLimit" | "autoContinue" | "offerResumeOnAnotherAccount" | "askBeforePayAsYouGo" | "midTaskAutoSwitch">>;
const toUpdate = (pool: AccountPool, members: Members, patch: PoolPatch = {}) => ({
  harness: pool.harness,
  members: members.map(({ accountRef, label, provider, kind, enabled }) => ({ accountRef, label, provider, kind, enabled })),
  onLimit: patch.onLimit ?? pool.onLimit,
  autoContinue: patch.autoContinue ?? pool.autoContinue,
  // Run preferences are written only when changed; an omitted one keeps its saved value (WS-15 contract).
  ...(patch.offerResumeOnAnotherAccount === undefined ? {} : { offerResumeOnAnotherAccount: patch.offerResumeOnAnotherAccount }),
  ...(patch.askBeforePayAsYouGo === undefined ? {} : { askBeforePayAsYouGo: patch.askBeforePayAsYouGo }),
  ...(patch.midTaskAutoSwitch === undefined ? {} : { midTaskAutoSwitch: patch.midTaskAutoSwitch }),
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
  /** True once the host can continue a run on another account mid-task (WS-5 hosted execution receipt). */
  midTaskSwitchAvailable?: boolean;
};

export function AccountPoolCard(props: PoolCardProps) {
  const target = useContext(AccountPoolTargetContext);
  const [harness, setHarness] = useState<PoolHarness>(target ?? "claude");
  const picker = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (target) picker.current?.focus();
  }, [target]);
  return <HarnessAccountPool key={harness} {...props} harness={harness} setHarness={setHarness} picker={picker} />;
}

function HarnessAccountPool({ client, observations, midTaskSwitchAvailable = false, harness, setHarness, picker }: PoolCardProps & {
  harness: PoolHarness;
  setHarness(harness: PoolHarness): void;
  picker: Ref<HTMLButtonElement>;
}) {
  const liveObservations = useProviderPoolObservations();
  const provider = useProviderSnapshot();
  const [pool, setPool] = useState<AccountPool | null>(null);
  const [local, setLocal] = useState<Members | null>(null);
  const [candidates, setCandidates] = useState<PoolCandidate[]>([]);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; label: string } | null>(null);
  const removalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const behaviorId = useId();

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

  const save = async (members: Members, patch: PoolPatch = {}, base = pool) => {
    if (!base) return;
    setLocal(members);
    setPool({ ...base, ...patch });
    setSaveFailed(false);
    try {
      const saved = await client.update(toUpdate(base, members, patch));
      setPool(saved);
      setLocal(saved.members);
      setConflict(false);
    } catch (failure: unknown) {
      if (failure instanceof PoolConflictError) { setConflict(true); return; }
      console.warn("[ai-accounts] pool save failed", failure instanceof Error ? failure.name : typeof failure);
      // ui-review P2: roll back to the saved value and say the save failed (not "didn't load").
      setPool(base);
      setLocal(base.members);
      setSaveFailed(true);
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
  // WS-15 reset contract (fccf42bd33): resetLimit is optional on the client. Success and a 409 (a newer limit) both re-read.
  const resetClient = client;
  const [failedResetLabel, setFailedResetLabel] = useState<string | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  const resetLimit = async (member: Members[number], limit: ObservedLimit) => {
    if (!resetClient.resetLimit) return;
    setFailedResetLabel(null);
    setResetting(member.id);
    try {
      await resetClient.resetLimit(member.id, limit.id);
    } catch (failure: unknown) {
      setFailedResetLabel(member.label);
      console.warn("[ai-accounts] reset limit failed", failure instanceof Error ? failure.name : typeof failure);
    } finally {
      await load();
      setResetting(null);
    }
  };

  const limitChoice = pool ? (
    <LimitChoice value={midTaskChoice(pool)} harness={harness} available={midTaskSwitchAvailable && typeof pool.midTaskAutoSwitch === "boolean"}
      onChange={(choice) => void save(members, midTaskPatch(pool, choice))} />
  ) : null;
  return (
    <section className="mx-pool" aria-label="Account pool">
      <header className="mx-settings-card__head">
        <div>
          <h3 className="mx-settings-card__title">Agents &amp; accounts</h3>
          <p className="mx-settings-card__description">Bring your subscriptions · auto-switches on limit.</p>
        </div>
        {/* The harness is chosen on the pool heading below; this menu keeps only the reset behaviour. */}
        {pool ? <Menu label="Account pool settings" trigger={<IconButton icon={Ellipsis} label="Account pool settings" />}
          sections={[{ id: "reset", items: [{
            id: "auto-continue", label: pool.autoContinue ? "Pause after a limit resets" : "Continue automatically after a reset",
            onSelect: () => void save(members, { autoContinue: !pool.autoContinue }),
          }] }]} /> : null}
      </header>
      {conflict ? (
        <p className="mx-pool__conflict" role="alert">
          Changed on another device.{" "}
          <button type="button" className="mx-button" onClick={() => void keepMine()}>Keep mine</button>{" "}
          <button type="button" className="mx-button" onClick={() => void load()}>Use theirs</button>
        </p>
      ) : null}
      {provider ? <AccountsOverview snapshot={provider.snapshot} observations={observations ?? liveObservations} now={provider.now}
        ranks={Object.fromEntries(members.filter(member => member.enabled && member.autoSwitchTarget).map((member, index) => [member.accountRef, index + 1]))}
        footer={limitChoice} />
      : pool && <AccountQuotaList members={members} emptyLabel={`No ${HARNESS_LABELS[harness]} accounts yet. Add a subscription, team seat or API key.`} observations={observations ?? liveObservations} onRemove={removeMember} onMove={move}
        candidates={members.length < 8 ? addable : []}
        onAdd={candidate => void save([...members, { ...candidate, id: crypto.randomUUID(), harness,
          position: members.length, enabled: true, autoSwitchTarget: candidate.kind !== "personal_subscription" }])} />}
      {!provider ? limitChoice : null}
      {/* Figma 34.11 (revised 3148:94294, Hamed 15:10): an order for new runs; a running session never switches. */}
      <div className="mx-pool__section" id={POOL_ORDER_ID}>
      <header className="mx-pool__rules-head">
        <div>
          {/* Orchestrator 34.11: Figma's "Account pool · Claude"; the harness name is a compact picker, not a tab row. */}
          <h3>Account pool ·{" "}
            <Menu label="Harness" align="start" trigger={
              <button ref={picker} type="button" className="mx-pool__harness-picker" aria-label={`Harness: ${HARNESS_LABELS[harness]}`}>
                {HARNESS_LABELS[harness]}<ChevronDown aria-hidden size={14} strokeWidth={1.75} />
              </button>
            } sections={[{ id: "harness", items: POOL_HARNESSES.map((id) => ({
              id, label: HARNESS_LABELS[id], disabled: id === harness,
              onSelect: () => { flushRemoval(); setHarness(id); },
            })) }]} />
          </h3>
          <p>Order for new runs. Running sessions never switch.</p>
        </div>
      </header>
      {/* Only auto-switch depends on the pool; the account list above reads the provider snapshot. */}
      {error ? <p className="mx-pool__error" role="alert">Auto-switch settings didn't load. <button type="button" className="mx-pool__retry" onClick={() => void load()}>Retry</button></p> : null}
      {saveFailed ? <p className="mx-pool__error" role="alert">Couldn't save. Try again.</p> : null}
      {failedResetLabel && <p className="mx-pool__error" role="alert">Couldn't reset {failedResetLabel}. Try again.</p>}
      {pool ? <PoolFallbackOrder members={members} observations={observations ?? liveObservations} now={provider?.now}
        onReorder={next => void save(next)} onRemove={removeMember}
        onResetLimit={resetClient.resetLimit ? (member, limit) => void resetLimit(member, limit) : undefined} resetting={resetting}
        footer={provider && members.length < 8 && addable.length > 0 ? (
          <div className="mx-pool__add-row">
            <Menu label="Add to fallback order" align="start" trigger={
              <Button tone="studio" size="sm" variant="ghost"><Plus aria-hidden size={12} />Add to order</Button>
            } sections={[{ id: "candidates", items: addable.map(candidate => ({
              id: candidate.accountRef, label: candidate.label,
              onSelect: () => void save([...members, { ...candidate, id: crypto.randomUUID(), harness,
                position: members.length, enabled: true, autoSwitchTarget: candidate.kind !== "personal_subscription" }]),
            })) }]} />
          </div>
        ) : null} /> : null}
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
      </div>
      {pool ? (
      <section className="mx-pool__section" aria-labelledby={behaviorId}>
      <h3 id={behaviorId} className="mx-pool__section-title">Behavior</h3>
      <div className="mx-settings-card mx-pool__behavior-card">
        <div className="mx-pool__toggle">
          <div>
            <span>Auto-switch for new runs <InfoTip label="About auto-switch">At a limit, new runs start on the next account in the order below. A running session is never swapped. Provider terms may limit using several personal subscriptions.</InfoTip></span>
            <small>Off by default. Team seats, API keys or credit only.</small>
          </div>
          <Switch label="Auto-switch for new runs" checked={pool.onLimit !== "ask"}
            onCheckedChange={(on) => void save(members, on ? { onLimit: "switch" } : midTaskPatch(pool, "ask"))} />
        </div>
      {/* Shown only where the gateway saves them; an older gateway omits both. */}
      {typeof pool.offerResumeOnAnotherAccount === "boolean" ? (
        <div className="mx-pool__toggle">
          <div>
            <span>Offer resume on another account</span>
            <small>A paused session asks first. It never switches by itself.</small>
          </div>
          <Switch label="Offer resume on another account" checked={pool.offerResumeOnAnotherAccount}
            onCheckedChange={(on) => void save(members, { offerResumeOnAnotherAccount: on })} />
        </div>
      ) : null}
      {typeof pool.askBeforePayAsYouGo === "boolean" ? (
        <div className="mx-pool__toggle">
          <div><span>Ask before using pay-as-you-go</span></div>
          <Switch label="Ask before using pay-as-you-go" checked={pool.askBeforePayAsYouGo}
            onCheckedChange={(on) => void save(members, { askBeforePayAsYouGo: on })} />
        </div>
      ) : null}
      </div>
      {/* A fixed rule, not a setting: Figma's Behavior card has only the three switches. */}
      <p className="mx-pool__note">Shared team workers always use team keys, never personal subscriptions.</p>
      </section>
      ) : null}
    </section>
  );
}
