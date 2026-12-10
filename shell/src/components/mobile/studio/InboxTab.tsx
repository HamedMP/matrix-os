import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  ageLabel,
  elsewhereMessage,
  inboxEmptyMessage,
  inboxSegmentSections,
  needsYouCategory,
  needsYouCount,
  optionLabel,
  pendingPermissionFor,
  primaryAction,
  type ApprovalOption,
  type DecisionView,
  type InboxSegment,
  type MergedInboxItem,
  type MobilePendingPermission,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { WebInboxRow } from "../m/InboxRow";
import { useMobileShellStore } from "@/stores/mobile-shell-store";
import type { WebMobileData } from "./use-web-mobile-data";
import type { useWebDecide } from "./use-web-mobile-data";
import { WebSegmented } from "./WebSegmented";
import { WebFleetScreen, WebFleetStrip } from "./WebFleetScreen";
import { missionCategory, NeedsYouFilters, useMissionActivity, WebMissionRow, type NeedsYouFilter } from "./WebNeedsYou";
import { Settings } from "@/components/Settings";
import { WebMoveSheet } from "./WebMoveSheet";
import { WebAgentPage } from "./WebAgentPage";
import { WebCapacityCards } from "./WebCapacityCards";
import { WebAlwaysAllowSheet } from "./WebAlwaysAllowSheet";
import { WebRaceScreen } from "./WebRaceScreen";
import { WebInboxInvitations } from "./web-team-sharing-mounts";
import { homeComputer } from "./web-mobile-reach";

function outcome(view: DecisionView | undefined): string | null {
  if (!view) return null;
  if (view.phase === "sending" || view.phase === "applied") return optionLabel(view.option);
  if (view.phase === "elsewhere") return elsewhereMessage(view);
  if (view.phase === "expired") return "Answer in the pane";
  return null;
}

function remaining(expiresAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function inboxSubtitle(count: number, computers: number): string {
  return `${count} need${count === 1 ? "s" : ""} you · across ${computers} ${computers === 1 ? "computer" : "computers"}`;
}

/** All caught up only when every computer answered; otherwise say what could not be checked, with Retry. */
function InboxEmpty({ empty, onRetry }: { empty: { title: string; detail: string; caughtUp: boolean }; onRetry: () => void }) {
  return (
    <div data-testid={empty.caughtUp ? "web-inbox-caught-up" : "web-inbox-cant-confirm"} className="px-8 py-12 text-center">
      <p className="font-semibold">{empty.title}</p>
      <p className="text-sm text-muted-foreground">{empty.detail}</p>
      {empty.caughtUp ? null : <Button variant="outline" className="mt-3 min-h-11" onClick={onRetry}>Retry</Button>}
    </div>
  );
}

/** Before the computer list answers: checking, or a failed list with Retry (Codex run 4 P1-8). */
function InboxComputersPending({ loading, onRetry }: { loading: boolean; onRetry: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
        <h1 className="text-[30px] font-semibold leading-[41px]">Inbox</h1>
      </header>
      {loading ? (
        <p data-testid="web-inbox-checking" className="px-4 py-2 text-sm text-muted-foreground">Checking your computers…</p>
      ) : (
        <div role="alert" className="px-8 py-12 text-center">
          <p className="font-semibold">Couldn&apos;t load your computers</p>
          <p className="text-sm text-muted-foreground">Try again to check their inboxes.</p>
          <Button variant="outline" className="mt-3 min-h-11" onClick={onRetry}>Retry</Button>
        </div>
      )}
    </div>
  );
}

/** M4 Inbox on Web Mobile (`3219:4018`), with the approval card (M4.4–M4.6). */
export function InboxTab({ data, decisions, now, onOpenSession }: { data: WebMobileData; decisions: ReturnType<typeof useWebDecide>; now: number; onOpenSession: (computerId: string, sessionRef: string) => void }) {
  const openItem = useMobileShellStore((state) => state.openItem);
  const openInboxItem = useMobileShellStore((state) => state.openInboxItem);
  const [segment, setSegment] = useState<InboxSegment>("needs_you");
  const [fleetOpen, setFleetOpen] = useState(false);
  // Mission control lives on the home computer (M17).
  const home = homeComputer(data.computers);
  const { inbox } = data;
  const count = needsYouCount(inbox);
  const empty = inboxEmptyMessage(inbox);
  const [filter, setFilter] = useState<NeedsYouFilter>("all");
  const [settingsSection, setSettingsSection] = useState<"agents-providers" | null>(null);
  // M17.3: the agent being moved (its mission-control node).
  const [moving, setMoving] = useState<string | null>(null);
  // M17.6: agent pages opened from rows and child cards, newest last (Back pops one).
  const [pages, setPages] = useState<string[]>([]);
  // M4.7: the race a "pick a winner" row opened.
  const [race, setRace] = useState<{ computerId: string; raceId: string } | null>(null);
  const queryClient = useQueryClient();
  // M17.1: mission control adds only the kinds the inbox does not carry, so nothing shows twice.
  const activity = useMissionActivity(home);
  const mission = activity.needsYou;
  const total = count + mission.length;
  const categories = [...inbox.needsYou.map((item) => needsYouCategory(item.kind)), ...mission.map(missionCategory)];
  const shownInbox = filter === "all" ? inbox.needsYou : inbox.needsYou.filter((item) => needsYouCategory(item.kind) === filter);
  const shownMission = filter === "all" ? mission : mission.filter((item) => missionCategory(item) === filter);
  const sections = inboxSegmentSections(inbox, segment, now)
    .filter((section) => segment !== "needs_you" || (!section.title.startsWith("Needs you") && filter === "all"));
  const inboxRow = (item: MergedInboxItem) => (
    <WebInboxRow
      key={`${item.computerId}/${item.id}`}
      testId={`web-inbox-row-${item.computerId}/${item.id}`}
      title={item.title}
      detail={[item.actor.name, item.actor.harness, item.computerLabel].filter(Boolean).join(" · ")}
      age={ageLabel(item.createdAt, now)}
      actionLabel={primaryAction(item)}
      outcome={outcome(decisions.viewOf(item))}
      onAction={() => (item.raceId ? setRace({ computerId: item.computerId, raceId: item.raceId }) : openInboxItem(`${item.computerId}/${item.id}`))}
    />
  );
  // After a decision the refresh may drop the row; keep it while Undo is possible.
  const open = openItem ? [...inbox.needsYou, ...inbox.earlier].find((item) => `${item.computerId}/${item.id}` === openItem) ?? decisions.decidedItem(openItem) : undefined;

  // The computer list decides which inboxes exist: until it answers, never claim there are none.
  if (data.computers.length === 0 && (data.loading || data.failed)) return <InboxComputersPending loading={data.loading} onRetry={() => void data.refresh()} />;

  const page = pages.at(-1);
  if (page && home) return <WebAgentPage home={home} lineageId={page} onBack={() => setPages((current) => current.slice(0, -1))} onOpenAgent={(lineageId) => setPages((current) => [...current, lineageId])} />;

  if (fleetOpen && home) return <WebFleetScreen home={home} onBack={() => setFleetOpen(false)} />;

  const raceComputer = race ? data.computers.find((computer) => computer.id === race.computerId) : undefined;
  if (race && raceComputer) {
    return <WebRaceScreen computer={raceComputer} raceId={race.raceId} onBack={() => setRace(null)} onPicked={() => void data.refresh()} />;
  }

  if (openItem) {
    const pending = open?.approval ? pendingPermissionFor(activity.approvals, open.approval.approvalId) : null;
    return <InboxItemView item={open} view={open ? decisions.viewOf(open) : undefined} offline={open ? data.unreachable.includes(open.computerId) : false} now={now} onBack={() => openInboxItem(null)} decisions={decisions} onOpenSession={onOpenSession} home={home} pending={pending} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
        <h1 className="text-[30px] font-semibold leading-[41px]">Inbox</h1>
        <p className="text-sm text-muted-foreground">{inboxSubtitle(total, data.computers.length)}</p>
      </header>
      {segment === "needs_you" ? <WebInboxInvitations /> : null}
      {home && segment === "needs_you" ? <WebFleetStrip home={home} onOpen={() => setFleetOpen(true)} /> : null}
      {home && segment === "needs_you" ? <WebCapacityCards home={home} /> : null}
      <InboxSegments segment={segment} count={total} onSegment={setSegment} />
      {segment === "needs_you" && total > 0 ? <NeedsYouFilters categories={categories} selected={filter} onSelect={setFilter} /> : null}
      {inbox.unsupported.length > 0 ? <p className="mx-4 rounded-md bg-secondary px-3 py-2 text-sm">{`Update Matrix on ${inbox.unsupported.join(", ")} to see its agents here.`}</p> : null}
      {segment === "needs_you" && total === 0 && sections.length === 0 && empty ? <InboxEmpty empty={empty} onRetry={() => void data.refresh()} /> : null}
      {sections.length === 0 && segment !== "needs_you" ? <p className="px-4 py-6 text-sm text-muted-foreground">{segment === "done" ? "Nothing finished yet." : "No activity yet."}</p> : null}
      {segment === "needs_you" && shownInbox.length + shownMission.length > 0 ? (
        <section aria-label="Needs you">
          <div className="flex items-center justify-between px-4 pb-1 pt-4">
            <h2 className="text-xs font-medium text-muted-foreground">{`Needs you · ${shownInbox.length + shownMission.length}`}</h2>
            <span className="text-xs font-medium">Oldest first</span>
          </div>
          {shownInbox.map(inboxRow)}
          {shownMission.map((item) => (
            <WebMissionRow key={item.id} item={item} onMove={() => setMoving(item.nodeId)} onSignIn={() => setSettingsSection("agents-providers")} onOpenPage={(lineageId) => setPages([lineageId])} />
          ))}
        </section>
      ) : null}
      {sections.map((section) => (
        <section key={section.title} aria-label={section.title}>
          <div className="flex items-center justify-between px-4 pb-1 pt-4">
            <h2 className="text-xs font-medium text-muted-foreground">{section.title}</h2>
            {section.trailing ? <span className="text-xs font-medium">{section.trailing}</span> : null}
          </div>
          {section.items.map(inboxRow)}
        </section>
      ))}
      {home && moving ? (
        <WebMoveSheet
          home={home}
          nodeId={moving}
          open
          onOpenChange={(next) => { if (!next) setMoving(null); }}
          onMoved={() => {
            setMoving(null);
            void queryClient.invalidateQueries({ queryKey: ["web-mobile-mission-needs-you"] });
            void queryClient.invalidateQueries({ queryKey: ["web-mobile-fleet"] });
          }}
        />
      ) : null}
      {/* Mounted only while open: the shared Settings loads its sections' data on mount. */}
      {settingsSection ? <Settings open onOpenChange={(next) => { if (!next) setSettingsSection(null); }} defaultSection={settingsSection} /> : null}
    </div>
  );
}

function InboxItemView({ item, view, offline, now, onBack, decisions, onOpenSession, home, pending }: {
  item: MergedInboxItem | undefined;
  view: DecisionView | undefined;
  offline: boolean;
  now: number;
  onBack: () => void;
  decisions: ReturnType<typeof useWebDecide>;
  onOpenSession: (computerId: string, sessionRef: string) => void;
  home: StudioComputer | null;
  /** M17.4: the pending permission behind this approval, when mission control knows it. */
  pending: MobilePendingPermission | null;
}) {
  const [undoFailed, setUndoFailed] = useState(false);
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const undoWithNotice = async (target: MergedInboxItem) => {
    setUndoFailed(false);
    if ((await decisions.undo(target)) === "failed") setUndoFailed(true);
  };
  return (
    // ph-no-capture: the request text can hold commands, paths and URLs; never in session replay.
    <div data-testid="web-inbox-item" className="ph-no-capture flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pt-[max(env(safe-area-inset-top),12px)]">
      <button type="button" onClick={onBack} className="min-h-11 self-start text-sm font-medium">Back</button>
      {!item ? <p data-testid="web-inbox-item-gone">This item is no longer waiting. It was answered or cleared on another device.</p> : (
        <>
          <DecisionNotice view={view} onUndo={() => void undoWithNotice(item)} />
          {undoFailed ? <p role="alert" className="text-sm">Couldn&apos;t undo. Your answer still stands; try again.</p> : null}
          <h1 className="text-lg font-semibold">{item.title}</h1>
          <p className="text-xs text-muted-foreground">{[item.actor.name, item.actor.harness, item.computerLabel].filter(Boolean).join(" · ")}</p>
          {item.approval && view?.phase !== "applied" && view?.phase !== "elsewhere" ? (
            <WebApprovalCard item={item} busy={view?.phase === "sending"} offline={offline} now={now} onDecide={(option) => void decisions.decide(item, option)} />
          ) : item.preview ? <p>{item.preview}</p> : null}
          {item.approval && pending && home && !offline && view?.phase !== "applied" && view?.phase !== "elsewhere" ? (
            <Button variant="ghost" className="min-h-11" onClick={() => setAlwaysAllow(true)}>Always allow…</Button>
          ) : null}
          {alwaysAllow && pending && home ? (
            <WebAlwaysAllowSheet home={home} pending={pending} open onOpenChange={setAlwaysAllow} onDone={() => { setAlwaysAllow(false); onBack(); }} />
          ) : null}
          {/* Questions, stalls and approvals that need the pane are answered in the session. */}
          {item.sessionRef ? (
            <Button variant="outline" className="min-h-11" onClick={() => onOpenSession(item.computerId, item.sessionRef as string)}>Open the session</Button>
          ) : null}
        </>
      )}
    </div>
  );
}

function DecisionNotice({ view, onUndo }: { view: DecisionView | undefined; onUndo: () => void }) {
  if (view?.phase === "elsewhere") return <p role="status" className="rounded-md bg-secondary px-3 py-2 text-sm">{elsewhereMessage(view)}</p>;
  if (view?.phase === "failed") return <p role="alert" className="rounded-md border border-destructive px-3 py-2 text-sm">Couldn&apos;t send your answer. Try again.</p>;
  if (view?.phase === "changed") return <p role="status" className="rounded-md bg-secondary px-3 py-2 text-sm">This request changed. Look again before you answer.</p>;
  if (view?.phase !== "applied") return null;
  return (
    <div role="status" className="flex items-center justify-between rounded-md bg-secondary px-3 py-2 text-sm">
      {view.undo === "gone" && view.decisionId ? "Already applied. The agent acted on it." : `${optionLabel(view.option)}. The agent continues.`}
      {view.undo === "available" ? <button type="button" className="min-h-11 px-2 font-medium" onClick={onUndo}>Undo</button> : null}
    </div>
  );
}

/** The approval's summary, binding and Deny/Approve (M4.4); also a blocked child's request in its parent (M3.10). */
export function WebApprovalCard({ item, busy, offline, now, onDecide }: { item: MergedInboxItem; busy: boolean; offline: boolean; now: number; onDecide: (option: ApprovalOption) => void }) {
  const approval = item.approval;
  if (!approval) return null;
  const live = approval.expiresAt > now;
  // An answer to a computer that is not reachable could not apply (MB-I4): wait for it.
  const disabled = busy || offline;
  return (
    <div data-testid="web-approval-card" className="ph-no-capture flex flex-col gap-2 rounded-[14px] bg-secondary p-4">
      <p>{approval.actionSummary}</p>
      <p className="text-xs text-muted-foreground">
        {live ? `Bound to this exact prompt · gen ${approval.sessionGeneration} · ${approval.actionDigest.slice(0, 8)} · expires in ${remaining(approval.expiresAt, now)}` : "The agent stopped waiting. Answer in the pane."}
      </p>
      {live && offline ? <p role="status" className="text-sm">Reconnect to approve</p> : null}
      {live ? (
        <div className="flex gap-2">
          {approval.options.includes("deny") ? <Button variant="outline" className="min-h-11 flex-1" disabled={disabled} onClick={() => onDecide("deny")}>Deny</Button> : null}
          {approval.options.includes("allow_session") ? <Button variant="secondary" className="min-h-11 flex-1" disabled={disabled} onClick={() => onDecide("allow_session")}>For this chat</Button> : null}
          {approval.options.includes("allow_once") ? <Button className="min-h-11 flex-1" disabled={disabled} onClick={() => onDecide("allow_once")}>Approve</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** M/Segmented control (M4.1): Needs you · N, Activity, Done. */
function InboxSegments({ segment, count, onSegment }: { segment: InboxSegment; count: number; onSegment: (segment: InboxSegment) => void }) {
  const options: { id: InboxSegment; label: string }[] = [
    { id: "needs_you", label: count > 0 ? `Needs you · ${count}` : "Needs you" },
    { id: "activity", label: "Activity" },
    { id: "done", label: "Done" },
  ];
  return <WebSegmented label="Inbox view" options={options} selected={segment} onSelect={onSegment} className="mx-4 mb-1" />;
}
