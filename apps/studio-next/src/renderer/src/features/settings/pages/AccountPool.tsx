import { isAutoSwitchTarget, type AccountPool, type PoolHarness, type PoolMember } from "@matrix-os/contracts/ai-accounts";
import { GripVertical, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { AgentMark, Button, Icon, IconButton, InfoTip, Menu, MenuItem, Pill, Select, SettingsRow, Switch, cx } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { FIGMA_POOL, type PoolRowView } from "../fixtures";
import { useLocalPrefs } from "../data/local-prefs";
import { reorder, type AccountRowView } from "../data/model";
import { isPoolHarness, membersOf, usePools } from "../data/pools";
import { useProviderView } from "../data/use-providers";
import { Card, Section, SkeletonRows } from "../parts";
import { useSettings } from "../store";

/**
 * 34.11 Account pool (`3148:94294`, revised 2026-12-09): the order new runs use for one harness.
 * Running sessions never switch. Auto-switch is opt-in and only targets team seats, API keys or
 * credit. Reorder by drag or Alt+↑/↓; remove with ×; add from this computer's accounts.
 */
export function AccountPoolPage({ harness }: { harness: string }) {
  const view = useProviderView();
  const route = view.routes.find((row) => row.harness === harness);
  const name = route?.name ?? harness;
  const pools = usePools((state) => state.pools);
  const load = usePools((state) => state.load);
  const save = usePools((state) => state.save);
  const prefs = useLocalPrefs();
  const openPage = useSettings((state) => state.open);
  const [offerResume, setOfferResume] = useState(true);
  const supported = isPoolHarness(harness);
  const entry = supported ? pools[harness] : undefined;

  useEffect(() => {
    if (!view.fixture && supported) void load(harness);
  }, [view.fixture, supported, harness, load]);

  const pool = entry?.pool ?? null;
  const rows: PoolRowView[] = view.fixture ? FIGMA_POOL : pool ? poolRows(pool, view.accounts) : [];
  const autoSwitch = view.fixture ? false : pool?.onLimit === "switch";

  const write = async (change: (pool: AccountPool) => Partial<Pick<AccountPool, "onLimit">> & { members?: ReturnType<typeof membersOf> }, done?: string) => {
    if (view.fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    if (!supported) return;
    // The revised design never continues a running session by itself, so autoContinue is always written off.
    const ok = await save(harness as PoolHarness, (current) => {
      const next = change(current);
      return { members: next.members ?? membersOf(current), onLimit: next.onLimit ?? current.onLimit, autoContinue: false };
    });
    if (ok && done) notify({ tone: "success", title: done });
    if (!ok) notify({ tone: "error", title: "Couldn't save the order", body: "Try again in a moment." });
  };

  const move = (from: number, to: number) => void write((current) => ({ members: reorder(membersOf(current), from, to) }));
  const remove = (ref: string) => void write((current) => ({ members: membersOf(current).filter((member) => member.accountRef !== ref) }), "Removed from the order");

  return (
    <>
      <section aria-label={`Account pool · ${name}`} className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="type-heading m-0 flex items-center text-text-primary">
            Account pool ·
            <Select
              label="Harness"
              value={harness}
              options={(view.routes.length ? view.routes : [{ harness, name }]).map((candidate) => ({ value: candidate.harness, label: candidate.name }))}
              onChange={(next) => openPage("agents-providers", next)}
              className="type-heading! ml-1 border-transparent! bg-transparent! pr-1! pl-0! hover:text-text-muted"
            />
          </h2>
          <p className="type-small m-0 text-text-muted">Order for new runs. Running sessions never switch.</p>
        </div>
        <Card label={`${name} account order`}>
          {!view.fixture && supported && (!entry || entry.status === "loading") ? <SkeletonRows count={2} height={60} /> : null}
          {!supported ? <p className="type-small m-0 px-4 py-4 text-text-muted">{name} uses one account. Pools come later for it.</p> : null}
          {entry?.status === "error" && !pool ? <p className="type-small m-0 px-4 py-4 text-text-muted">The account order isn't available on this computer yet.</p> : null}
          {(view.fixture || pool) && rows.length === 0 ? <p className="type-small m-0 px-4 py-4 text-text-muted">No accounts in the order yet. Add one below.</p> : null}
          {rows.map((row, index) => (
            <PoolRow key={row.ref} row={row} index={index} count={rows.length} harness={harness} onMove={move} onRemove={remove} fixture={view.fixture} />
          ))}
        </Card>
        {supported || view.fixture ? <AddToOrder harness={harness} pool={pool} fixture={view.fixture} onAdd={(candidate) => void write((current) => ({ members: [...membersOf(current), { ...candidate, enabled: true }] }), `${candidate.label} added`)} /> : null}
      </section>
      <Section title="Behavior" className="mt-7">
        <Card>
          <SettingsRow title="Auto-switch for new runs" description="Off by default. Team seats, API keys or credit only."
            control={<Switch label="Auto-switch for new runs" checked={autoSwitch} disabled={entry?.saving} onChange={(on) => void write(() => ({ onLimit: on ? "switch" : "ask" }), on ? "Auto-switch is on for new runs" : "Auto-switch is off")} />} />
          <SettingsRow title="Offer resume on another account" description="A paused session asks first. It never switches by itself."
            control={<Switch label="Offer resume on another account" checked={offerResume} onChange={setOfferResume} />} />
          <SettingsRow title="Ask before using pay-as-you-go"
            control={<Switch label="Ask before using pay-as-you-go" checked={prefs.askPayAsYouGo} onChange={(value) => prefs.set("askPayAsYouGo", value)} />} />
        </Card>
      </Section>
    </>
  );
}

const STATUS_TONE = { failed: "failed", info: "info", neutral: "neutral", done: "done" } as const;

function PoolRow({ row, index, count, harness, onMove, onRemove, fixture }: {
  row: PoolRowView; index: number; count: number; harness: string; fixture: boolean;
  onMove(from: number, to: number): void; onRemove(ref: string): void;
}) {
  const [over, setOver] = useState(false);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const to = event.key === "ArrowUp" ? index - 1 : index + 1;
    if (to >= 0 && to < count) onMove(index, to);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    const from = Number(event.dataTransfer.getData("text/x-pool-index"));
    if (Number.isInteger(from)) onMove(from, index);
  };
  return (
    <div
      role="group"
      tabIndex={0}
      aria-label={`${index + 1}. ${row.name}, ${row.status.label}. Alt+Up or Alt+Down to move.`}
      draggable
      onDragStart={(event) => event.dataTransfer.setData("text/x-pool-index", String(index))}
      onDragOver={(event) => { event.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      onKeyDown={onKeyDown}
      className={cx("group relative flex h-[60px] items-center gap-3 border-b border-border-default pr-4 pl-4 outline-none focus-visible:bg-surface-hover", over && "bg-sidebar-hover")}
    >
      <span aria-hidden className="absolute left-0.5 hidden cursor-grab text-text-faint group-hover:block"><Icon icon={GripVertical} size={12} /></span>
      <AgentMark agent={harness} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body-medium truncate text-text-primary">{row.name}</span>
        <span className="type-small truncate text-text-muted">{row.sub}</span>
      </span>
      <span className="type-small shrink-0 text-text-muted">{row.usage}</span>
      <Pill tone={STATUS_TONE[row.status.tone]}>{row.status.label}</Pill>
      {row.resettable ? (
        <ResetNow name={row.name} fixture={fixture} />
      ) : null}
      <IconButton icon={X} label={`Remove ${row.name} from the order`} className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100" onClick={() => (fixture ? notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }) : onRemove(row.ref))} />
    </div>
  );
}

/**
 * "Reset now" on an account at its limit: asks the provider for the window again right away (a
 * fresh Provider V3 read with live usage probes) instead of waiting for the next poll. Providers
 * reset the window itself; when it has reset, the row goes back to Ready and auto-switch can use it.
 */
function ResetNow({ name, fixture }: { name: string; fixture: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    setBusy(true);
    await useSettings.getState().loadProviders({ refresh: true, force: true });
    setBusy(false);
    notify({ tone: "info", title: `${name} checked`, body: "Usage is current. It's back in the order once the provider resets its window." });
  };
  return <Button size="sm" variant="outline" loading={busy} onClick={() => void run()}>Reset now</Button>;
}

function AddToOrder({ harness, pool, fixture, onAdd }: { harness: string; pool: AccountPool | null; fixture: boolean; onAdd(candidate: { accountRef: string; label: string; provider: string; kind: PoolMember["kind"] }): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const entry = usePools((state) => (isPoolHarness(harness) ? state.pools[harness] : undefined));
  const candidates = (entry?.candidates ?? []).filter((candidate) => !pool?.members.some((member) => member.accountRef === candidate.accountRef));
  const full = (pool?.members.length ?? 0) >= 8;
  return (
    <div className="flex items-center gap-1.5">
      <Button ref={anchor} size="sm" variant="ghost" icon={Plus} disabled={full} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>Add to order</Button>
      <InfoTip label="About the order">New runs start on the first account with room. Personal subscriptions are never switched to automatically; that's the providers' terms.</InfoTip>
      <Menu anchor={anchor} open={open} onClose={() => setOpen(false)} label="Add to order">
        {fixture ? <MenuItem onSelect={() => { setOpen(false); notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); }}>Matrix AI credit</MenuItem> : null}
        {!fixture && candidates.length === 0 ? <MenuItem disabled onSelect={() => setOpen(false)}>Every account is in the order</MenuItem> : null}
        {candidates.map((candidate) => (
          <MenuItem key={candidate.accountRef} onSelect={() => { setOpen(false); onAdd(candidate); }} trail={<span className="type-caption text-text-faint">{KIND_LABEL[candidate.kind]}</span>}>
            {candidate.label}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

const KIND_LABEL: Record<PoolMember["kind"], string> = { personal_subscription: "Manual only", team_seat: "Team seat", api_key: "API key", matrix_credit: "Credit" };

/** Live rows: members in order with each account's first usage window; the first account with room is Next. */
function poolRows(pool: AccountPool, accounts: readonly AccountRowView[]): PoolRowView[] {
  let nextGiven = false;
  return [...pool.members].sort((a, b) => a.position - b.position).map((member) => {
    const account = accounts.find((candidate) => candidate.id === member.accountRef || (member.kind === "matrix_credit" && candidate.managed));
    const window = account?.windows[0];
    const limited = Boolean(window && window.percent >= 100);
    let status: PoolRowView["status"];
    if (!member.enabled) status = { label: "Paused", tone: "neutral" };
    else if (account && !account.signedIn) status = { label: "Signed out", tone: "neutral" };
    else if (limited) status = { label: "Limit reached", tone: "failed" };
    // Personal subscriptions are never an auto-switch target (revised 34.11): you pick them by hand.
    else if (!isAutoSwitchTarget(member.kind)) status = { label: "Manual only", tone: "neutral" };
    else if (!nextGiven) { nextGiven = true; status = { label: "Next", tone: "info" }; }
    else status = { label: "Standby", tone: "neutral" };
    const reset = window?.caption.match(/resets (.*)$/)?.[1];
    return {
      ref: member.accountRef,
      name: member.label,
      sub: limited && reset ? `resets in ${reset}` : KIND_LABEL[member.kind],
      usage: window ? window.caption.replace(/ · resets .*$/, "") : "",
      status,
      resettable: limited,
    };
  });
}
