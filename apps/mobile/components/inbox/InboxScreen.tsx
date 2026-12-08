import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, SectionList, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { MInboxRow } from "@/components/m/InboxRow";
import { MNavBar } from "@/components/m/NavBar";
import { Chip } from "@/components/ui";
import { withRefreshTap } from "@/lib/haptics";
import { elsewhereMessage, optionLabel, type DecisionView } from "@/lib/inbox/decide";
import { ageLabel, inboxEmptyMessage, needsYouCount, primaryAction, type MergedInboxItem } from "@/lib/inbox/model";
import type { InboxState } from "@/lib/inbox/use-inbox";
import { mTokens } from "@/lib/m-tokens";
import { inboxItemHref } from "@/lib/inbox/routes";
import { sessionHref } from "@/lib/studio/session-routes";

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
}

type Segment = "needs_you" | "earlier";

function inboxSubtitle(count: number, computers: number): string {
  return `${count} need${count === 1 ? "s" : ""} you · across ${computers} ${computers === 1 ? "computer" : "computers"}`;
}

function InboxHeader({ subtitle, count, segment, onSegment, blockedRow, onOpenNotificationSettings, unsupported }: {
  subtitle: string | undefined;
  count: number;
  segment: Segment;
  onSegment: (segment: Segment) => void;
  blockedRow: InboxScreenProps["blockedRow"];
  onOpenNotificationSettings: InboxScreenProps["onOpenNotificationSettings"];
  unsupported: readonly string[];
}) {
  return (
    <View>
      <MNavBar title="Inbox" subtitle={subtitle} />
      <View style={styles.segments}>
        <Chip testID="inbox-segment-needs-you" label={count > 0 ? `Needs you · ${count}` : "Needs you"} selected={segment === "needs_you"} onPress={() => onSegment("needs_you")} />
        <Chip testID="inbox-segment-earlier" label="Earlier" selected={segment === "earlier"} onPress={() => onSegment("earlier")} />
      </View>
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
function InboxListEmpty({ empty, onRetry }: { empty: { title: string; detail: string; caughtUp: boolean } | null; onRetry: () => void }) {
  if (!empty) return <Text style={styles.note}>Nothing earlier today.</Text>;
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
export function InboxScreen({ inbox, computerCount, viewOf, blockedRow, onOpenNotificationSettings }: InboxScreenProps) {
  const router = useRouter();
  const now = useNow(30_000);
  const [segment, setSegment] = useState<Segment>("needs_you");
  const [refreshing, setRefreshing] = useState(false);
  const { merged } = inbox;
  const count = needsYouCount(merged);
  const empty = inbox.inventoryFailed
    ? { title: "Couldn't load your computers", detail: "Try again to check their inboxes.", caughtUp: false }
    : inboxEmptyMessage(merged);
  const data = segment === "needs_you" ? merged.needsYou : merged.earlier;

  const open = (item: MergedInboxItem) => {
    if (item.approval) router.push(inboxItemHref(item.computerId, item.id) as never);
    else if (item.sessionRef) router.push(sessionHref(item.computerId, item.sessionRef) as never);
    else router.push(inboxItemHref(item.computerId, item.id) as never);
  };

  const header = (
    <InboxHeader
      subtitle={inbox.loading || inbox.inventoryFailed ? undefined : inboxSubtitle(count, computerCount)}
      count={count}
      segment={segment}
      onSegment={setSegment}
      blockedRow={blockedRow}
      onOpenNotificationSettings={onOpenNotificationSettings}
      unsupported={merged.unsupported}
    />
  );

  return (
    <View style={styles.screen}>
      <SectionList
        testID="inbox-list"
        sections={data.length > 0 ? [{ key: segment, data }] : []}
        keyExtractor={(item) => `${item.computerId}/${item.id}`}
        ListHeaderComponent={header}
        stickySectionHeadersEnabled={false}
        initialNumToRender={12}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={withRefreshTap(() => {
          setRefreshing(true);
          void inbox.refresh().finally(() => setRefreshing(false));
        })} />}
        ListEmptyComponent={inbox.loading ? undefined : (
          <InboxListEmpty empty={(segment === "needs_you" || inbox.inventoryFailed) ? empty : null} onRetry={() => void inbox.refresh()} />
        )}
        renderItem={({ item }) => {
          const view = viewOf(item);
          const action = primaryAction(item);
          return (
            <MInboxRow
              testID={`inbox-row-${item.computerId}/${item.id}`}
              title={item.title}
              detail={[item.actor.name, item.actor.harness, item.computerLabel].filter(Boolean).join(" · ")}
              age={ageLabel(item.createdAt, now)}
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
  segments: { flexDirection: "row", gap: theme.v2.space[8], paddingHorizontal: mTokens.margin, paddingBottom: theme.v2.space[8] },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  note: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle, paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[16] },
}));
