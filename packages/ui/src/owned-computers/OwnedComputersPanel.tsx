"use client";
import type { OwnedComputerSummary } from "@matrix-os/contracts";
import { ComputerIdentityMarkButton } from "../studio/computers/ComputerIdentityMarkButton.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { setComputerName, useComputerIdentityDetails, validateComputerName } from "../studio/computers/computer-identity-store.js";
import { Button } from "../Button";
import { ChevronRight, Ellipsis, Plus } from "lucide-react";
import { IconButton } from "../studio/primitives/IconButton";
import { ComputerStatusPill, type ComputerStatus } from "./ComputerStatusPill";
import { ComputerDetailView, RemoveComputerDialog } from "./ComputerDetailView";
import { Menu } from "../studio/shell/Menu";
import { HostComputerPanel } from "./HostComputerPanel";
import { InstallCommand } from "./owned-computer-controls";
import {
  OWNED_COMPUTERS_FAILURE_COPY,
  createOwnedComputersClient,
  ownedComputerLastSeenLabel,
  ownedComputerPlatformLabel,
  ownedComputersAtLimit,
  withoutOwnedComputer,
  type OwnedComputerList,
  type OwnedComputersFailure,
  type OwnedComputersTransport,
} from "./owned-computers-model";

const CLOCK_TICK_MS = 30_000;
/** Bounded background refresh while the panel is open and the page is visible. */
const REFRESH_MS = 30_000;

type LoadState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; list: OwnedComputerList };

export interface OwnedComputersPanelProps {
  /** Changes when the signed-in identity changes, so state never leaks across accounts. */
  scope: string;
  transport: OwnedComputersTransport;
  /** Called after a rename, setting change or removal succeeds, so other computer lists can refresh. */
  onChanged?: () => void;
  /** Figma 3g.8: a host-supplied first row (the hosted Main computer), shown in the same list. */
  leadingRow?: ReactNode;
  /** Figma 3g.8: host-supplied rows after the owned computers (paired matrix-node machines), in the same list. */
  trailingRows?: readonly ReactNode[];
  /** Opens matrix-node pairing; with it, Add becomes a menu (install Matrix / pair a node). */
  onPairNode?: () => void;
  /** Each loaded owned list, e.g. for the 3g.8 Defaults computer choices. */
  onLoaded?: (computers: readonly OwnedComputerSummary[]) => void;
  /** A host action on an owned computer's row, before its status (Electron's Use / Current switch). */
  rowAction?: (computer: OwnedComputerSummary) => ReactNode;
  /** Also called by the header's Refresh, so the host re-reads its own rows (e.g. the runtime list). */
  onRefresh?: () => void;
}

export function OwnedComputersPanel(props: OwnedComputersPanelProps) {
  return <OwnedComputersContent key={props.scope} transport={props.transport} onChanged={props.onChanged} leadingRow={props.leadingRow}
    trailingRows={props.trailingRows} onPairNode={props.onPairNode} onLoaded={props.onLoaded} rowAction={props.rowAction} onRefresh={props.onRefresh} />;
}

function logFailure(operation: OwnedComputersFailure, error: unknown) {
  console.warn(`[owned-computers] ${operation} failed`, error instanceof Error ? error.name : "UnknownError");
}

function OwnedComputersContent({ transport, onChanged, leadingRow, trailingRows = [], onPairNode, onLoaded, rowAction, onRefresh }: {
  transport: OwnedComputersTransport; onChanged?: () => void; leadingRow?: ReactNode; trailingRows?: readonly ReactNode[]; onPairNode?: () => void;
  onLoaded?: (computers: readonly OwnedComputerSummary[]) => void; rowAction?: (computer: OwnedComputerSummary) => ReactNode; onRefresh?: () => void;
}) {
  // The host's own rows (Main computer, paired nodes) stay listed whatever the owned-computers read does.
  const hostRows = leadingRow || trailingRows.length > 0
    ? <ul className="mx-settings-card mx-computers__list" aria-label="Connected computers">{leadingRow}{trailingRows}</ul>
    : null;
  const client = useMemo(() => createOwnedComputersClient(transport), [transport]);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [now, setNow] = useState(() => new Date());
  const [pending, setPending] = useState<Record<string, true>>({});
  const [failure, setFailure] = useState<{ machineId: string | null; kind: OwnedComputersFailure } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<OwnedComputerSummary | null>(null);
  // Figma 3g.8 row chevron: the open computer's view replaces the list; Rename and Remove live there.
  const [openId, setOpenId] = useState<string | null>(null);
  const [showHost, setShowHost] = useState(false);
  const loadedList = state.status === "ready" ? state.list.computers : null;
  useEffect(() => { if (loadedList) onLoaded?.(loadedList); }, [loadedList, onLoaded]);
  const [showInstall, setShowInstall] = useState(false);
  // List loads never race changes: a load is applied only if no change was in
  // flight or started while it ran. A discarded load is retried once all
  // changes settle, so the list catches up with the server without ever
  // overwriting a saved reply or bringing back a removed computer.
  // Per-row sequences order overlapping requests for the same computer.
  const rowSequence = useRef<Record<string, number>>({});
  const loadController = useRef<AbortController | null>(null);
  const mutationsInFlight = useRef(0);
  const mutationEpoch = useRef(0);
  const reloadAfterMutations = useRef(false);

  const load = useCallback((mode: "initial" | "background") => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    const epoch = mutationEpoch.current;
    client.list({ signal: controller.signal }).then(
      (list) => {
        if (controller.signal.aborted) return;
        if (mutationsInFlight.current > 0 || mutationEpoch.current !== epoch) {
          // Changes still running retry this load when they settle; if they
          // already settled, retry now with a load that starts after them.
          if (mutationsInFlight.current > 0) reloadAfterMutations.current = true;
          else load(mode);
          return;
        }
        setState({ status: "ready", list });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        logFailure("load", error);
        // A failed background refresh keeps the last good list on screen.
        if (mode === "initial") setState({ status: "error" });
      },
    );
  }, [client]);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- Bounded, schema-validated owner inventory; loads are aborted on unmount and superseded by newer loads.
  useEffect(() => {
    load("initial");
    const refresh = () => { if (typeof document === "undefined" || document.visibilityState !== "hidden") load("background"); };
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      loadController.current?.abort();
    };
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  function begin(machineId: string): { sequence: number } {
    const sequence = (rowSequence.current[machineId] ?? 0) + 1;
    rowSequence.current[machineId] = sequence;
    mutationsInFlight.current += 1;
    mutationEpoch.current += 1;
    setPending((current) => ({ ...current, [machineId]: true }));
    return { sequence };
  }

  function finish(machineId: string, sequence: number, changed: boolean) {
    mutationsInFlight.current -= 1;
    mutationEpoch.current += 1;
    if (mutationsInFlight.current === 0 && reloadAfterMutations.current) {
      reloadAfterMutations.current = false;
      load("background");
    }
    if (changed) onChanged?.();
    if (rowSequence.current[machineId] !== sequence) return;
    setPending((current) => {
      const next = { ...current };
      delete next[machineId];
      return next;
    });
  }

  // A removal that settles after the owner moved on must not close another computer's confirmation.
  function closeRemoveConfirmation(machineId: string) {
    setRemoveTarget((current) => (current?.machineId === machineId ? null : current));
  }

  async function confirmRemove() {
    const target = removeTarget;
    if (!target) return;
    const ticket = begin(target.machineId);
    setFailure(null);
    let changed = false;
    try {
      await client.remove(target.machineId);
      changed = true;
      setState((current) => (current.status === "ready" ? { status: "ready", list: withoutOwnedComputer(current.list, target.machineId) } : current));
      closeRemoveConfirmation(target.machineId);
    } catch (error: unknown) {
      logFailure("remove", error);
      setFailure({ machineId: target.machineId, kind: "remove" });
      closeRemoveConfirmation(target.machineId);
    } finally {
      finish(target.machineId, ticket.sequence, changed);
    }
  }

  const retryLoad = () => { setState({ status: "loading" }); load("initial"); };
  /** Figma 3g.8 header: "Your computers", one quiet overflow menu and the outline Add computer. */
  const head = ({ atLimit, owned }: { atLimit: boolean; owned: OwnedComputerSummary[] | null }) => (
    <div className="mx-computers__head">
      <div className="min-w-0">
        <h3>Your computers</h3>
      </div>
      <div className="mx-computers__actions">
        {/* Choosing a host needs the owned list; without it the menu only refreshes. */}
        <Menu label="More computer actions" align="end" trigger={<IconButton icon={Ellipsis} label="More computer actions" />}
          sections={[{ id: "more", items: [
            ...(owned ? [{ id: "host", label: "Choose host computer", onSelect: () => setShowHost(true) }] : []),
            { id: "refresh", label: "Refresh", onSelect: () => { onRefresh?.(); if (owned) load("background"); else retryLoad(); } },
          ] }]} />
        {onPairNode ? (
          // Pairing a node is not counted against the owned-computer limit, so Add stays open at the limit.
          <Menu label="Add computer" align="end" trigger={
            <Button tone="studio" variant="outline" size="sm"><Plus aria-hidden size={12} />Add computer</Button>
          } sections={[{ id: "add", items: [
            { id: "install", label: "Install on a computer", disabled: atLimit, onSelect: () => setShowInstall(true) },
            { id: "pair", label: "Pair with matrix-node", onSelect: onPairNode },
          ] }]} />
        ) : (owned?.length ?? 0) > 0 || trailingRows.length > 0 || leadingRow ? (
          <Button
            tone="studio"
            variant="outline"
            size="sm"
            disabled={atLimit}
            aria-describedby={atLimit ? "owned-computers-limit" : undefined}
            onClick={() => setShowInstall((value) => !value)}
          >
            <Plus aria-hidden size={12} />Add computer
          </Button>
        ) : null}
      </div>
    </div>
  );

  if (state.status === "loading") {
    return <section aria-label="Your own computers" aria-busy="true" className="py-4 text-sm opacity-70">Loading your computers…</section>;
  }
  if (state.status === "error") {
    return (
      // Lead 3g.8 (QA 78d7d1c4ae): the loaded layout stays (header with its actions, full-width card of the host's
      // rows); the failure is a row inside the card.
      <section aria-label="Your own computers" className="mx-computers">
        {head({ atLimit: false, owned: null })}
        {showInstall ? <InstallSteps /> : null}
        <ul className="mx-settings-card mx-computers__list" aria-label="Connected computers">
          {leadingRow}
          {trailingRows}
          <li className="mx-computers__row mx-computers__load-failure">
            <p role="alert" className="text-sm">{OWNED_COMPUTERS_FAILURE_COPY.load}</p>
            <Button tone="studio" variant="outline" size="sm" onClick={retryLoad}>Try again</Button>
          </li>
        </ul>
      </section>
    );
  }

  const { list } = state;
  if (showHost) return <HostComputerPanel now={now} transport={transport} computers={list.computers} onBack={() => setShowHost(false)} />;
  const atLimit = ownedComputersAtLimit(list);
  const removeDialog = (
    <RemoveComputerDialog
      open={removeTarget !== null}
      name={removeTarget?.name ?? "computer"}
      description="Matrix stops reaching this computer right away, and its share links, sites and shared sessions stop working. Files and data stay on the machine itself."
      busy={removeTarget !== null && pending[removeTarget.machineId] === true}
      onCancel={() => setRemoveTarget(null)}
      onConfirm={() => { void confirmRemove(); }}
    />
  );
  // A removed computer's view closes on its own: it is no longer in the list.
  const opened = openId === null ? undefined : list.computers.find((computer) => computer.machineId === openId);
  if (opened) {
    const platform = ownedComputerPlatformLabel(opened);
    return (
      <>
        <IdentityComputerDetail
          computerId={`computer:${opened.runtimeSlot}`}
          defaultLabel={opened.name}
          status={pillStatus(opened.status)}
          onBack={() => setOpenId(null)}
          facts={[
            { label: "Last seen", value: ownedComputerLastSeenLabel(opened.lastSeenAt, now) },
            ...(platform ? [{ label: "System", value: platform }] : []),
          ]}
          remove={{ onRequest: () => setRemoveTarget(opened), busy: pending[opened.machineId] === true }}
          failure={failure?.machineId === opened.machineId ? OWNED_COMPUTERS_FAILURE_COPY[failure.kind] : null}
        >
          <p className="mx-computers__note">To update this computer, run the install command on it again.</p>
        </IdentityComputerDetail>
        {removeDialog}
      </>
    );
  }
  return (
    // Figma 3g.8 `3049:12637`: one "Your computers" card of compact rows; Add is the one outline action.
    <section aria-label="Your own computers" className="mx-computers">
      {head({ atLimit, owned: list.computers })}
      {atLimit ? (
        <p id="owned-computers-limit" className="text-xs opacity-70">
          You can connect up to {list.limit} of your own computers. Remove one to add another.
        </p>
      ) : null}
      {showInstall && !atLimit ? <InstallSteps /> : null}
      {failure && failure.machineId === null ? <p role="alert" className="text-xs">{OWNED_COMPUTERS_FAILURE_COPY[failure.kind]}</p> : null}
      {list.computers.length === 0 ? (
        <>
          {hostRows}
          {/* Any listed computer (Main computer, paired nodes) means no pitch card: Add computer covers installing
              (Figma keeps that flow on Add a computer 87.1). The pitch is for a page with no computers at all. */}
          {trailingRows.length > 0 || leadingRow ? null : <EmptyState />}
        </>
      ) : (
        <>
        <ul className="mx-settings-card mx-computers__list" aria-label="Connected computers">
          {leadingRow}
          {list.computers.map((computer) => (
            <OwnedComputerRow
              key={computer.machineId}
              computer={computer}
              now={now}
              failure={failure?.machineId === computer.machineId ? OWNED_COMPUTERS_FAILURE_COPY[failure.kind] : null}
              onOpen={() => setOpenId(computer.machineId)}
              action={rowAction?.(computer)}
            />
          ))}
          {trailingRows}
        </ul>
        {/* Figma 3g.8's list has no update note; it is in each owned computer's view (lead nit). */}
        </>
      )}
      {removeDialog}
    </section>
  );
}

function InstallSteps() {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-[var(--matrix-border,var(--border-subtle))] p-3">
      <p className="text-xs">Run this on the computer, then approve it in your browser when asked.</p>
      <InstallCommand />
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--matrix-border,var(--border-subtle))] px-4 py-6 text-center">
      <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="opacity-60">
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </svg>
      <h4 className="text-sm font-medium">Use your own computer, free</h4>
      <p className="max-w-sm text-xs opacity-70">
        Install Matrix on an always-on laptop or server and use it from here like a hosted computer.
      </p>
      <InstallCommand />
    </div>
  );
}

/**
 * A computer's view titled and renamed through the identity store (t14m (a): one display name everywhere; Rename
 * never PATCHes the machine record). Saving the default label clears the owner's name.
 */
function IdentityComputerDetail({ computerId, defaultLabel, ...view }: { computerId: string; defaultLabel: string }
  & Omit<ComponentProps<typeof ComputerDetailView>, "name" | "rename" | "renameUnavailable">) {
  const details = useComputerIdentityDetails(computerId, defaultLabel);
  const [saving, setSaving] = useState(false);
  const [renameFailed, setRenameFailed] = useState(false);
  async function rename(next: string): Promise<boolean> {
    const checked = validateComputerName(next);
    if (!checked.ok) return false;
    setSaving(true);
    setRenameFailed(false);
    const result = await setComputerName(computerId, checked.value === defaultLabel ? null : checked.value);
    setSaving(false);
    if (!result.ok) setRenameFailed(true);
    return result.ok;
  }
  return (
    <ComputerDetailView {...view} name={details.name}
      failure={renameFailed ? "Couldn't rename this computer. Try again." : view.failure}
      {...(details.renamable ? { rename: { onSave: rename, busy: saving } } : { renameUnavailable: "Names can't be changed on this computer yet." })} />
  );
}

function OwnedComputerRow({
  computer,
  now,
  failure,
  onOpen,
  action,
}: {
  computer: OwnedComputerSummary;
  now: Date;
  failure: string | null;
  onOpen: () => void;
  action?: ReactNode;
}) {
  const platform = ownedComputerPlatformLabel(computer);
  // t14m (a): the identity-store name is the one display name; the machine record's name is only its default.
  const { name } = useComputerIdentityDetails(`computer:${computer.runtimeSlot}`, computer.name);
  return (
    <li className="mx-computers__row">
      <div className="mx-computers__main">
        {/* Figma section 89: the computer's mark, as the sidebar shows it, and the way to change it. */}
        <ComputerIdentityMarkButton computerId={`computer:${computer.runtimeSlot}`} name={name} />
        <div className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{name}</span>
          <p className="mt-1 truncate text-xs opacity-70">
            {ownedComputerLastSeenLabel(computer.lastSeenAt, now)}{platform ? ` · ${platform}` : ""}
          </p>
        </div>
        <div className="mx-computers__row-actions">
          {action}
          <ComputerStatusPill status={pillStatus(computer.status)} />
          <IconButton icon={ChevronRight} label={`Open ${name}`} onClick={onOpen} />
        </div>
      </div>
      {failure ? <p role="alert" className="mx-computers__failure">{failure}</p> : null}
    </li>
  );
}

function pillStatus(status: OwnedComputerSummary["status"]): ComputerStatus {
  return status === "online" ? "connected" : status === "offline" ? "offline" : "connecting";
}
