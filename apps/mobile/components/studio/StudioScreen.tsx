import { useAuth } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { AddIcon, CloseIcon, SearchIcon } from "@/components/m/icons";
import { MNavBar } from "@/components/m/NavBar";
import { MToast } from "@/components/m/Toast";
import { ComputerStrip } from "@/components/studio/ComputerStrip";
import { NewSessionSheet, type NewSessionKind } from "@/components/studio/NewSessionSheet";
import { Chip, ConfirmDialog, ItemRowSkeletons, TextField } from "@/components/ui";
import { useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { useMobileClient } from "@/lib/client";
import { mTokens } from "@/lib/m-tokens";
import { studioSubtitle, type StudioComputer, type StudioSession } from "@/lib/studio/model";
import { useStudioSelection } from "@/lib/studio/selection";
import { allSessions, filterCounts, filterLabel, filterSummaryStates, groupSessions, type SessionFilter } from "@/lib/studio/sessions";
import { sessionHref } from "@/lib/studio/session-routes";
import { studioStorageScope, useSessionActions } from "@/lib/studio/use-session-actions";
import type { StudioComputersState } from "@/lib/studio/use-studio-computers";
import { twoWordShellSessionName } from "@/lib/shell-session-names";
import { SessionList } from "@/components/studio/SessionList";

/** Ticks so "as of" labels age without new data. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Skeletons only after 150 ms, never a flash (MB-F3). */
function useDelayedFlag(on: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [on, delayMs]);
  return on && shown;
}

const FILTERS: SessionFilter[] = ["all", "needs_you", "working", "done"];

export interface StudioScreenProps {
  data: StudioComputersState;
}

/** M2.1 nav bar: Search and + on top; `query` is null while search is closed. */
function StudioNavBar({ subtitle, query, onQuery, onNewSession }: {
  subtitle: string | undefined;
  query: string | null;
  onQuery: (query: string | null) => void;
  onNewSession: () => void;
}) {
  return (
    <MNavBar
      title="Studio"
      subtitle={subtitle}
      actions={[
        query === null
          ? { icon: SearchIcon, label: "Search sessions", onPress: () => onQuery("") }
          : { icon: CloseIcon, label: "Close search", onPress: () => onQuery(null) },
        { icon: AddIcon, label: "New session", onPress: onNewSession },
      ]}
    >
      {query !== null ? (
        <TextField
          testID="studio-search"
          accessibilityLabel="Search sessions"
          placeholder="Search sessions"
          value={query}
          onChangeText={onQuery}
          returnKeyType="search"
          clearable
        />
      ) : null}
    </MNavBar>
  );
}

/** M2 Studio (`3215:294`, `3215:576`): computer strip, filters, and the sessions of every computer. */
export function StudioScreen({ data }: StudioScreenProps) {
  const { userId } = useAuth();
  const router = useRouter();
  const client = useMobileClient();
  const [selection, select] = useStudioSelection(userId);
  const [filter, setFilter] = useState<SessionFilter>("all");
  const [pages, setPages] = useState<Record<string, number>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  /** M2.1 search: null while closed. */
  const [query, setQuery] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ session: StudioSession; value: string } | null>(null);
  const { startDraftChat } = useCanonicalChatSession();
  const actions = useSessionActions(userId, {
    isOffline: (computerId) => data.connection?.[computerId] === "offline" || data.connection?.[computerId] === "reconnecting",
    labelOf: (computerId) => data.computers.find((c) => c.id === computerId)?.label ?? "your computer",
    storageScope: studioStorageScope(userId, data.computers),
  });
  const connectedKey = data.computers.filter((c) => data.connection?.[c.id] === "connected").map((c) => c.id).join(",");
  const { replayOffline } = actions;
  useEffect(() => {
    // A computer came back (or the app started): send routine edits saved while it was away.
    void replayOffline();
  }, [connectedKey, replayOffline]);
  const now = useMinuteClock();
  const showSkeleton = useDelayedFlag(data.loading, mTokens.skeletonDelayMs);

  const effectiveSelection = selection === "all" || data.computers.some((c) => c.id === selection) ? selection : "all";
  const computersById = useMemo(() => Object.fromEntries(data.computers.map((c) => [c.id, c])) as Record<string, StudioComputer>, [data.computers]);
  const states = query ? filterSummaryStates(data.states, query) : data.states;
  // Counts follow the visible rows: archived sessions are hidden, so they are not counted.
  const counts = filterCounts(allSessions(states).filter((s) =>
    (effectiveSelection === "all" || s.computerId === effectiveSelection) && !actions.prefs.archived.has(`${s.computerId}/${s.id}`)));
  const sections = groupSessions({ computers: data.computers, states, selection: effectiveSelection, filter, prefs: actions.prefs, pages, connection: data.connection });

  const refresh = async () => {
    setRefreshing(true);
    try {
      await data.refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const start = async (kind: NewSessionKind, computerId: string) => {
    if (kind === "chat") {
      setSheetOpen(false);
      // A new session is a new conversation, never the chat that was open last.
      startDraftChat();
      router.push("/(drawer)" as never);
      return;
    }
    if (kind === "agent") {
      // swarm-stub: agents.spawn({ target: "tab" }) from WS-4; today's agent flow until it lands.
      setSheetOpen(false);
      router.push("/agents/new" as never);
      return;
    }
    setStarting(true);
    setStartError(null);
    try {
      const sessionId = await client.computer(computerId).terminals.create(twoWordShellSessionName());
      setSheetOpen(false);
      await data.refresh();
      router.push(sessionHref(computerId, sessionId) as never);
    } catch (error: unknown) {
      console.warn("[studio] new terminal failed", error instanceof Error ? error.name : typeof error);
      setStartError("Couldn't start a terminal. Try again.");
    } finally {
      setStarting(false);
    }
  };

  const header = (
    <View>
      <StudioNavBar
        subtitle={data.loading ? undefined : studioSubtitle(data.totals)}
        query={query}
        onQuery={setQuery}
        onNewSession={() => setSheetOpen(true)}
      />
      {data.failed ? (
        <View style={styles.inset}>
          <MBanner testID="studio-error" tone="error" message="Couldn't load your computers." actionLabel="Retry" onAction={() => void data.refresh()} />
        </View>
      ) : null}
      {data.computers.length > 0 ? (
        <>
          <ComputerStrip computers={data.computers} states={data.states} connection={data.connection} totals={data.totals} selection={effectiveSelection} onSelect={select} now={now} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
            {FILTERS.map((entry) => (
              <Chip key={entry} testID={`studio-filter-${entry}`} label={filterLabel(entry, counts)} selected={filter === entry} onPress={() => setFilter(entry)} />
            ))}
          </ScrollView>
        </>
      ) : null}
      {showSkeleton ? <View testID="studio-skeleton"><ItemRowSkeletons count={3} leadingSize={20} leadingShape="round" /></View> : null}
    </View>
  );

  const empty = !data.loading && data.computers.length === 0 && !data.failed ? (
    <MEmptyState
      testID="studio-empty"
      title="Add a computer"
      description="Pair a Mac or start your free Matrix computer to run agents here."
    />
  ) : null;

  return (
    <View style={styles.screen}>
      <SessionList
        header={header}
        sections={sections}
        computersById={computersById}
        prefs={actions.prefs}
        renames={actions.renames}
        showComputerInDetail={false}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        onOpen={(session) => router.push(sessionHref(session.computerId, session.id) as never)}
        onLongPress={(session) => setRenaming({ session, value: session.name })}
        onPin={actions.togglePin}
        onArchive={actions.archive}
        onRename={(session) => setRenaming({ session, value: session.name })}
        onRetry={() => void data.refresh()}
        onShowMore={(key) => setPages((current) => ({ ...current, [key]: (current[key] ?? 1) + 1 }))}
        onOpenComputer={(computerId) => select(computerId)}
        empty={empty}
        now={now}
      />
      {actions.toast ? (
        <MToast testID="studio-toast" message={actions.toast.message} tone={actions.toast.tone} onUndo={actions.toast.undo} />
      ) : null}
      <NewSessionSheet
        visible={sheetOpen}
        computers={data.computers}
        defaultComputerId={effectiveSelection === "all" ? null : effectiveSelection}
        busy={starting}
        error={startError}
        onClose={() => setSheetOpen(false)}
        onStart={(kind, computerId) => void start(kind, computerId)}
      />
      <ConfirmDialog
        visible={renaming !== null}
        title="Rename"
        message="Give this session a name you'll recognize."
        confirmLabel="Rename"
        dismissAccessibilityLabel="Cancel rename"
        field={renaming ? {
          accessibilityLabel: "Session name",
          value: renaming.value,
          maxLength: 120,
          onChangeText: (value) => setRenaming((current) => (current ? { ...current, value } : current)),
        } : undefined}
        onCancel={() => setRenaming(null)}
        onConfirm={() => {
          if (renaming) void actions.rename(renaming.session, renaming.value);
          setRenaming(null);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  filters: { gap: theme.v2.space[8], paddingHorizontal: mTokens.margin, paddingBottom: theme.v2.space[8] },
}));
