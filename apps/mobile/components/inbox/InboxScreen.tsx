import { useRouter } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import { RefreshControl, SectionList, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { MInboxRow } from "@/components/m/InboxRow";
import { MNavBar } from "@/components/m/NavBar";
import { MSegmentedControl } from "@/components/m/SegmentedControl";
import { MFleetStrip } from "@/components/m/FleetStrip";
import { MissionRow, NeedsYouFilters, type NeedsYouFilter } from "@/components/inbox/MissionNeedsYou";
import { withRefreshTap } from "@/lib/haptics";
import { elsewhereMessage, optionLabel, type DecisionView } from "@/lib/inbox/decide";
import type { MobileFleetSnapshot, MobileNeedsYouItem } from "@matrix-os/contracts/mobile";
import { ageLabel, inboxEmptyMessage, inboxSegmentSections, needsYouCategory, needsYouCount, primaryAction, type InboxSegment, type MergedInboxItem } from "@/lib/inbox/model";
import type { InboxState } from "@/lib/inbox/use-inbox";
import { mTokens } from "@/lib/m-tokens";
import { inboxItemHref, raceHref } from "@/lib/inbox/routes";
import { sessionHref } from "@/lib/studio/session-routes";
import { TERMINAL_PRESENCE_SOURCE } from "@/lib/studio/terminal-agent-presence";

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function outcomeText(view: DecisionView | undefined): string | null {
  if (!view) return null;
  if (view.phase === "sending" || view.phase === "applied") return optionLabel(view.option);
  if (view.phase === "elsewhere") return elsewhereMessage(view);
  if (view.phase === "expired") return "Answer in the pane";
  return null;
}

export interface InboxScreenProps {
  inbox: InboxState;
  /** "Turn on notifications" when this phone blocked them (MB-A7); null otherwise. */
  blockedRow?: { title: string; detail: string } | null;
  onOpenNotificationSettings?: () => void;
  computerCount: number;
  viewOf: (item: MergedInboxItem) => DecisionView | undefined;
  /** M17 fleet strip on top of Needs you, once the home computer serves mission control. */
  fleet?: { snapshot: MobileFleetSnapshot; onOpen: () => void } | null;
  /** M17.1 mission-control rows the inbox does not carry, and their actions. */
  mission?: { items: MobileNeedsYouItem[]; onMove: (item: MobileNeedsYouItem) => void; onSignIn: () => void; onOpenPage: (lineageId: string) => void } | null;
  /** M17.9 cards (reclaim, job computer) shown on top of Needs you. */
  capacity?: ReactNode;
  /** ENG-767 §19 · Figma 100.10 frame 1: pending team invitations, above Needs you. */
  invitations?: ReactNode;
}

type InboxRow = { type: "inbox"; item: MergedInboxItem } | { type: "mission"; item: MobileNeedsYouItem };
interface InboxRowsSection { key: string; title: string; trailing: string | null; data: InboxRow[] }

type Segment = InboxSegment;

function inboxSubtitle(count: number, computers: number): string {
  return `${count} need${count === 1 ? "s" : ""} you · across ${computers} ${computers === 1 ? "computer" : "computers"}`;
}

function InboxHeader({ subtitle, count, segment, onSegment, blockedRow, onOpenNotificationSettings, unsupported, fleet, filters, capacity, invitations }: {
  invitations?: ReactNode;
  subtitle: string | undefined;
  count: number;
  segment: Segment;
  onSegment: (segment: Segment) => void;
  blockedRow: InboxScreenProps["blockedRow"];
  onOpenNotificationSettings: InboxScreenProps["onOpenNotificationSettings"];
  unsupported: readonly string[];
  fleet: InboxScreenProps["fleet"];
  filters: ReactNode;
  capacity: ReactNode;
}) {
  return (
    <View>
      <MNavBar title="Inbox" subtitle={subtitle} />
      {invitations}
      {fleet && segment === "needs_you" ? <View style={styles.segments}><MFleetStrip snapshot={fleet.snapshot} onOpen={fleet.onOpen} /></View> : null}
      {capacity && segment === "needs_you" ? <View style={styles.segments}>{capacity}</View> : null}
      <View style={styles.segments}>
        <MSegmentedControl
          accessibilityLabel="Inbox view"
          selected={segment}
          onSelect={onSegment}
          options={[
            { id: "needs_you", label: count > 0 ? `Needs you · ${count}` : "Needs you", testID: "inbox-segment-needs-you" },
            { id: "activity", label: "Activity", testID: "inbox-segment-activity" },
            { id: "done", label: "Done", testID: "inbox-segment-done" },
          ]}
        />
      </View>
      {filters}
      {blockedRow ? (
        <View style={styles.inset}>
          <MBanner testID="inbox-push-blocked" tone="info" message={`${blockedRow.title}. ${blockedRow.detail}`} actionLabel={onOpenNotificationSettings ? "Settings" : undefined} onAction={onOpenNotificationSettings} />
        </View>
      ) : null}
      {unsupported.length > 0 ? (
        <View style={styles.inset}>
          <MBanner testID="inbox-unsupported" tone="info" message={`Update Matrix on ${unsupported.join(", ")} to see its agents here.`} />
        </View>
      ) : null}
    </View>
  );
}

/** Caught up only when every computer answered; otherwise what could not be checked, with Retry (M4.3). */
function InboxListEmpty({ empty, segment, onRetry }: { empty: { title: string; detail: string; caughtUp: boolean } | null; segment: Segment; onRetry: () => void }) {
  if (!empty) return <Text style={styles.note}>{segment === "done" ? "Nothing finished yet." : "No activity yet."}</Text>;
  return (
    <MEmptyState
      testID={empty.caughtUp ? "inbox-caught-up" : "inbox-cant-confirm"}
      title={empty.title}
      description={empty.detail}
      actionLabel={empty.caughtUp ? undefined : "Retry"}
      onAction={empty.caughtUp ? undefined : onRetry}
    />
  );
}

/** M4.1 Inbox (`3219:4018`): what needs you on every computer, oldest first; honest empty state (M4.3). */
export function InboxScreen({ inbox, computerCount, viewOf, blockedRow, onOpenNotificationSettings, fleet, mission, capacity, invitations }: InboxScreenProps) {
  const router = useRouter();
  const now = useNow(30_000);
  const [segment, setSegment] = useState<Segment>("needs_you");
  const [refreshing, setRefreshing] = useState(false);
  const { merged } = inbox;
  const count = needsYouCount(merged);
  const empty = inbox.inventoryFailed
    ? { title: "Couldn't load your computers", detail: "Try again to check their inboxes.", caughtUp: false }
    : inboxEmptyMessage(merged);
  const [filter, setFilter] = useState<NeedsYouFilter>("all");
  // M17.1: mission control adds only the kinds the inbox does not carry, so nothing shows twice.
  const missionItems = mission?.items ?? [];
  const total = count + missionItems.length;
  const categories = [...merged.needsYou.map((item) => needsYouCategory(item.kind)), ...missionItems.map((item) => needsYouCategory(item.kind))];
  const shownInbox = filter === "all" ? merged.needsYou : merged.needsYou.filter((item) => needsYouCategory(item.kind) === filter);
  const shownMission = filter === "all" ? missionItems : missionItems.filter((item) => needsYouCategory(item.kind) === filter);
  const needsYouSection: InboxRowsSection[] = segment === "needs_you" && shownInbox.length + shownMission.length > 0
    ? [{ key: "needs_you", title: `Needs you · ${shownInbox.length + shownMission.length}`, trailing: "Oldest first", data: [...shownInbox.map((item) => ({ type: "inbox" as const, item })), ...shownMission.map((item) => ({ type: "mission" as const, item }))] }]
    : [];
  const sections: InboxRowsSection[] = [
    ...needsYouSection,
    ...inboxSegmentSections(merged, segment, now)
      .filter((section) => segment !== "needs_you" || (!section.title.startsWith("Needs you") && filter === "all"))
      .map((section) => ({ key: section.title, title: section.title, trailing: section.trailing, data: section.items.map((item) => ({ type: "inbox" as const, item })) })),
  ];

  const open = (item: MergedInboxItem) => {
    if (item.raceId) router.push(raceHref(item.computerId, item.raceId) as never);
    else if (item.approval) router.push(inboxItemHref(item.computerId, item.id) as never);
    else if (item.sessionRef) router.push(sessionHref(item.computerId, item.sessionRef) as never);
    else router.push(inboxItemHref(item.computerId, item.id) as never);
  };

  const header = (
    <InboxHeader
      subtitle={inbox.loading || inbox.inventoryFailed ? undefined : inboxSubtitle(total, computerCount)}
      count={total}
      filters={segment === "needs_you" && total > 0 ? <NeedsYouFilters categories={categories} selected={filter} onSelect={setFilter} /> : null}
      segment={segment}
      onSegment={setSegment}
      blockedRow={blockedRow}
      onOpenNotificationSettings={onOpenNotificationSettings}
      unsupported={merged.unsupported}
      fleet={fleet}
      capacity={capacity}
      invitations={segment === "needs_you" ? invitations : null}
    />
  );

  return (
    <View style={styles.screen}>
      <SectionList
        testID="inbox-list"
        sections={sections}
        keyExtractor={(row) => (row.type === "inbox" ? `${row.item.computerId}/${row.item.id}` : `mission/${row.item.id}`)}
        ListHeaderComponent={header}
        renderSectionHeader={({ section }) => (
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{section.title}</Text>
            {section.trailing ? <Text style={styles.sectionTrailing}>{section.trailing}</Text> : null}
          </View>
        )}
        stickySectionHeadersEnabled={false}
        initialNumToRender={12}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={withRefreshTap(() => {
          setRefreshing(true);
          void inbox.refresh().finally(() => setRefreshing(false));
        })} />}
        ListEmptyComponent={inbox.loading ? undefined : (
          <InboxListEmpty empty={(segment === "needs_you" || inbox.inventoryFailed) ? empty : null} segment={segment} onRetry={() => void inbox.refresh()} />
        )}
        renderItem={({ item: row }) => {
          if (row.type === "mission") {
            return <MissionRow item={row.item} onMove={() => mission?.onMove(row.item)} onSignIn={mission?.onSignIn ?? (() => undefined)} onOpenPage={(lineageId) => mission?.onOpenPage(lineageId)} />;
          }
          const item = row.item;
          const view = viewOf(item);
          const terminalAttention = item.source === TERMINAL_PRESENCE_SOURCE;
          const action = terminalAttention ? "Open" : primaryAction(item);
          return (
            <MInboxRow
              testID={`inbox-row-${item.computerId}/${item.id}`}
              title={item.title}
              detail={[item.actor.name, item.actor.harness, item.computerLabel, terminalAttention ? item.preview : null].filter(Boolean).join(" · ")}
              age={terminalAttention && item.createdAt === 0 ? "Time unknown" : ageLabel(item.createdAt, now)}
              state={item.state}
              actionLabel={action}
              outcome={outcomeText(view)}
              onAction={() => open(item)}
              onPress={() => open(item)}
            />
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  segments: { paddingHorizontal: mTokens.margin, paddingBottom: theme.v2.space[8] },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: mTokens.margin, paddingTop: theme.v2.space[12], paddingBottom: theme.v2.space[4] },
  sectionTitle: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textSubtle },
  sectionTrailing: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textDefault },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  note: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle, paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[16] },
}));
