/**
 * The Calendar app: toolbar, calendars rail, the active view, the event
 * popover, the composer or agent panel, and the confirmations that guard
 * anything that notifies other people.
 */
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";
import { AppFrame, ShortcutSheet, aiAccessMessage, openIntegrationsSettings, useAiAccess, useOfficeHomeFlag, useShortcutSheet, type AiAccessBridge, type ConnectBridge, type OfficeHomeBridge } from "../../../_shared/office-ui";
import { CalendarHome } from "./home/CalendarHome";
import { usePendingDeclines } from "./home/pending-declines";
import { instantToMs, type EventResponse, type IsoInstant } from "../../../_shared/office-accounts/types/calendar";
import { dayKeyAt, defaultCalendar, type CalendarStore } from "../model";
import { AgentSlot } from "./AgentSlot";
import type { AgentHighlight, AgentSlotPanelProps } from "./agentSlotTypes";
import { CalendarMain } from "./CalendarMain";
import { CalendarRail } from "./CalendarRail";
import { CalendarSheet } from "./CalendarSheet";
import { CalendarToolbar } from "./CalendarToolbar";
import { calendarIndex } from "./colors";
import { ConfirmGuestChange } from "./ConfirmGuestChange";
import { canEdit } from "./eventActions";
import { EventComposer } from "./EventComposer";
import { EventPopover } from "./EventPopover";
import { formatZoneShort, wallInputValue } from "./format";
import { SHORTCUTS, isEditableTarget, keyCommand } from "./gridMath";

/** The grid's key map for the `?` sheet (spec 2788 X-4). */
const CALENDAR_SHORTCUT_ROWS = SHORTCUTS.map((entry) => ({ label: entry.action, keys: [entry.keys.split(" / ")] }));
import { useCalendarState, useNow } from "./hooks";
import { statusBanners } from "./StatusBanners";
import { useEventChanges } from "./useEventChanges";

export interface CalendarAppProps {
  store: CalendarStore;
  /** Clock for the current-time line; tests pass a fixed one. */
  now?: () => number;
  /** Provider free-busy for the agent panel, so its lookups do not repaint the grid's overlays. */
  getFreeBusy?: AgentSlotPanelProps["getFreeBusy"];
  /** The host bridge, for the office flag (`studio_v2 && studio_v2_office`, spec 2788 CAL-3). */
  officeBridge?: OfficeHomeBridge;
}

/** The element drawn for an event, proposal or marker id, if it is on screen. */
function findDrawn(id: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>("[data-event-id], [data-proposal-id], [data-marker-id]")]
    .find((item) => item.dataset.eventId === id || item.dataset.proposalId === id || item.dataset.markerId === id);
}

export function CalendarApp({ store, now = Date.now, getFreeBusy, officeBridge }: CalendarAppProps) {
  const state = useCalendarState(store);
  // With the office home on, Calendar opens on the Today home (H.4); the grid views stay one click away.
  const officeHomeOn = useOfficeHomeFlag(officeBridge) === true;
  // CAL-2 also holds when a composer was opened before the proposal's start and saved after it.
  useEffect(() => { store.setProposalExpiry(officeHomeOn); }, [store, officeHomeOn]);
  // Pending declines belong to the app, so Decline and its Undo survive switching from Today to the grid.
  const dismissProposal = useCallback((proposalId: string) => store.dismissProposal(proposalId), [store]);
  const declines = usePendingDeclines(dismissProposal);
  // Ask a rabbit needs AI allowed for Calendar; otherwise Today says so instead of offering it.
  const aiAccess = useAiAccess(typeof window === "undefined" ? undefined : (window.MatrixOS as AiAccessBridge | undefined));
  const declinedNow = useRef(declines.declining);
  useEffect(() => { declinedNow.current = declines.declining; }, [declines.declining]);
  const isDeclined = useCallback((proposalId: string) => declinedNow.current.includes(proposalId), []);
  // A declined proposal waiting out its Undo is not drawn on the grid and cannot be opened (Codex P1).
  const gridState = useMemo(() => (declines.declining.length === 0 ? state
    : { ...state, proposals: state.proposals.filter((proposal) => !declines.declining.includes(proposal.id)) }), [state, declines.declining]);
  const [homeOpen, setHomeOpen] = useState(true);
  const [rabbitRequest, setRabbitRequest] = useState<{ text: string } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useShortcutSheet();
  const currentTime = useNow(now);
  const calendarsById = useMemo(() => calendarIndex(state.calendars), [state.calendars]);
  const pendingIds = useMemo(() => new Set(state.pendingEventIds), [state.pendingEventIds]);
  const popoverAnchor = useRef<HTMLElement | null>(null);
  const highlightRef = useRef<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  // A time from an agent answer that has no proposal block (free times, a reschedule, a draft's time).
  const [marker, setMarker] = useState<AgentHighlight | null>(null);
  const changes = useEventChanges(store, state);
  const selected = selectedId ? state.events.find((event) => event.id === selectedId) ?? null : null;

  function isEditable(eventId: string): boolean {
    const event = state.events.find((item) => item.id === eventId);
    return Boolean(event && canEdit(event, calendarsById[event.calendarId], state.pendingEventIds));
  }

  function openNew() {
    setSelectedId(null);
    store.openNewDraft();
  }

  /** Escape closes the topmost side panel: the composer (discarding it, like Cancel), then the agent panel. */
  function closeTopPanel(): boolean {
    if (state.draft) {
      if (state.draft.status === "saving") return false;
      store.closeDraft();
      return true;
    }
    if (!agentOpen) return false;
    closeAgent();
    return true;
  }

  /** The marker belongs to the agent's answers, so it goes with the panel (and hides behind the composer, like the panel). */
  const readUpcoming = useCallback((start: IsoInstant, end: IsoInstant) => store.readEvents(start, end), [store]);
  // The panel ran the home's request; a reopened panel must not run it again.
  const takeRabbitRequest = useCallback(() => setRabbitRequest(null), []);

  function closeAgent() {
    setAgentOpen(false);
    setMarker(null);
  }

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("[role='dialog'], [role='alertdialog']")) return;
    if (event.key === "Escape") {
      if (closeTopPanel()) event.preventDefault();
      return;
    }
    if (isEditableTarget(event.target)) return;
    const command = keyCommand({ key: event.key, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey });
    if (!command) return;
    event.preventDefault();
    if (command.type === "today") store.goToToday();
    else if (command.type === "shift") store.shift(command.steps);
    else if (command.type === "view") {
      setHomeOpen(false);
      store.setView(command.view);
    }
    else openNew();
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // A time chip in the agent panel: go to its day, then focus the event or proposal once it is drawn.
  // A slot with no proposal block on the grid is drawn as a marker instead.
  function highlight(target: AgentHighlight) {
    highlightRef.current = target.id;
    const drawnAsProposal = target.type === "slot" && state.proposals.some((proposal) => proposal.id === target.id);
    setMarker(target.type === "slot" && !drawnAsProposal ? target : null);
    store.goToDate(dayKeyAt(instantToMs(target.start), state.timeZone));
  }

  useEffect(() => {
    const id = highlightRef.current;
    const element = id ? findDrawn(id) : undefined;
    if (!element) return;
    highlightRef.current = null;
    element.focus();
  }, [state.events, state.proposals, state.range, marker]);

  function openEvent(eventId: string, anchor: HTMLElement) {
    popoverAnchor.current = anchor;
    setSelectedId(eventId);
  }

  function onProposal(proposalId: string) {
    const proposal = state.proposals.find((item) => item.id === proposalId);
    if (!proposal || declines.declining.includes(proposalId)) return;
    // An agent proposal whose start has passed cannot be added (spec 2788 CAL-2).
    if (officeHomeOn && proposal.source === "agent" && instantToMs(proposal.start) <= currentTime) return;
    if (state.draft) {
      const zone = state.draft.draft.allDay ? state.timeZone : state.draft.draft.timeZone;
      store.setDraftTimes(wallInputValue(proposal.start, zone), wallInputValue(proposal.end, zone), zone);
      return;
    }
    setSelectedId(null);
    store.openDraftFromProposal(proposalId);
  }

  function pickDay(day: string) {
    store.goToDate(day);
    store.setView("day");
  }

  function respond(response: EventResponse) {
    if (selected) void store.respond(selected.id, response);
  }

  // The composer and the agent are transient, so they open as a sheet over the
  // grid rather than as the frame's side column, which would narrow the grid.
  // The agent panel stays mounted (hidden) while the composer covers it, so
  // its answers are still there to pick another time from after Cancel.
  const sheet = state.draft || agentOpen
    ? (
      <CalendarSheet label={state.draft ? "Event composer" : "Agent"}>
        {state.draft && <EventComposer store={store} state={state} draftState={state.draft} onApplyProposal={onProposal} />}
        {agentOpen && (
          <div className="cal-agent-holder" hidden={Boolean(state.draft)}>
            <AgentSlot store={store} now={now} getFreeBusy={getFreeBusy} onHighlight={highlight} onClose={closeAgent} initialRequest={rabbitRequest} onRequestTaken={takeRabbitRequest} expireProposals={officeHomeOn} isDeclined={isDeclined} />
          </div>
        )}
      </CalendarSheet>
    )
    : null;
  const pendingCount = state.pendingEventIds.length;
  const showHome = officeHomeOn && homeOpen && !state.draft;

  return (
    <>
      {showHome ? (
        <CalendarHome
          state={state}
          now={currentTime}
          canCreate={defaultCalendar(state.calendars) !== null}
          readEvents={readUpcoming}
          onView={(view) => {
            setHomeOpen(false);
            store.goToToday();
            store.setView(view);
          }}
          onNew={() => {
            setHomeOpen(false);
            openNew();
          }}
          onProposal={(proposalId) => {
            setHomeOpen(false);
            onProposal(proposalId);
          }}
          onDecline={dismissProposal}
          declines={declines}
          onRecheckAccounts={() => void store.loadAccounts()}
          aiUnavailable={aiAccess === "available" || aiAccess === "checking" ? null : aiAccessMessage(aiAccess, "Calendar", "calendar")}
          onConnect={() => void openIntegrationsSettings(officeBridge as ConnectBridge | undefined, "google_calendar")}
          onAskRabbit={(text) => {
            setHomeOpen(false);
            setRabbitRequest({ text });
            setAgentOpen(true);
          }}
        />
      ) : (
      <AppFrame
        className="cal-app"
        title="Calendar"
        titleIcon={<CalendarDays size={18} />}
        toolbar={(
          <CalendarToolbar
            range={state.range}
            loading={state.eventsStatus === "loading"}
            agentOpen={agentOpen}
            canCreate={defaultCalendar(state.calendars) !== null && state.draft?.status !== "saving"}
            onToday={() => store.goToToday()}
            onShift={(steps) => store.shift(steps)}
            onView={(next) => store.setView(next)}
            onNew={openNew}
            onRefresh={() => void store.refresh()}
            onToggleAgent={() => (agentOpen ? closeAgent() : setAgentOpen(true))}
            {...(officeHomeOn ? {
              // Today reads today's events: go back to the range holding today, so the home never
              // draws another week's events (it shows no "Free" until they are loaded).
              onHome: () => { store.goToToday(); setHomeOpen(true); },
            } : {})}
          />
        )}
        banner={statusBanners({
          state,
          onRetryEvents: () => void store.loadEvents({ force: true }),
          onRetryAccounts: () => void store.loadAccounts(),
          onDismissMutation: () => store.clearMutationError(),
        })}
        leftRail={<CalendarRail state={state} onPickDay={(day) => store.goToDate(day)} onToggle={(id, visible) => store.setCalendarVisible(id, visible)} />}
        leftRailLabel="Calendars"
        statusBar={(
          <>
            <span>Time zone: {state.timeZone} ({formatZoneShort(state.timeZone, currentTime)})</span>
            {pendingCount > 0 && <span role="status">Saving {pendingCount} {pendingCount === 1 ? "change" : "changes"}…</span>}
            {state.proposals.some((proposal) => proposal.source === "agent") && <span>Agent proposals on the grid</span>}
          </>
        )}
      >
        <div className="cal-stage">
          <CalendarMain
            store={store}
            state={gridState}
            now={currentTime}
            calendarsById={calendarsById}
            isEditable={isEditable}
            onOpenEvent={openEvent}
            onCreate={(day, start, end) => {
              setSelectedId(null);
              store.openDraftForGrid(day, start, end);
            }}
            onChangeTime={changes.changeTime}
            onProposal={onProposal}
            expireProposals={officeHomeOn}
            onPickDay={pickDay}
            onNewEvent={openNew}
            marker={state.draft ? null : marker}
          />
          {sheet}
          {/* A Decline made on Today keeps its Undo after switching to the grid (spec 2788 §4). */}
          {declines.declining.length > 0 && (
            <div className="oui-home__live" aria-live="polite">
              <div className="oui-home__undo" role="status">
                <span>{declines.declining.length === 1 ? "Proposal declined" : `${declines.declining.length} proposals declined`}</span>
                <button type="button" className="oui-button oui-button--ghost" onClick={declines.undo}>Undo</button>
              </div>
            </div>
          )}
        </div>
      </AppFrame>
      )}
      {selected && (
        <EventPopover
          event={selected}
          calendar={calendarsById[selected.calendarId]}
          timeZone={state.timeZone}
          anchorRef={popoverAnchor}
          editable={isEditable(selected.id)}
          pending={pendingIds.has(selected.id)}
          onClose={() => setSelectedId(null)}
          onEdit={() => {
            setSelectedId(null);
            store.openEditDraft(selected.id);
          }}
          onDelete={() => {
            setSelectedId(null);
            changes.remove(selected.id);
          }}
          onRespond={respond}
        />
      )}
      <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} rows={CALENDAR_SHORTCUT_ROWS} />
      <ConfirmGuestChange change={changes.pending} onNotify={() => changes.finish(true)} onSilent={() => changes.finish(false)} onCancel={changes.cancel} />
    </>
  );
}
