import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { AlwaysAllowSheet } from "@/components/fleet/AlwaysAllowSheet";
import { MApprovalCard } from "@/components/m/ApprovalCard";
import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { Button, Icon, PressableScale } from "@/components/ui";
import { BackIcon } from "@/components/ui/icons";
import { elsewhereMessage, optionLabel } from "@/lib/inbox/decide";
import { useHomeMissionActivity } from "@/lib/fleet/use-home-fleet";
import { useInboxContext } from "@/lib/inbox/inbox-context";
import { pendingPermissionFor, type MergedInboxItem } from "@/lib/inbox/model";
import { parseInboxItemParams } from "@/lib/inbox/routes";
import { AnalyticsMask } from "@/lib/analytics";
import { mTokens } from "@/lib/m-tokens";
import { sessionHref } from "@/lib/studio/session-routes";

// The mask is a View that also hides its contents from session replay; typed as one so it takes a style.
const MaskedView = AnalyticsMask as unknown as typeof View;

/** An inbox item: the approval card (M4.4–M4.6) or the ask, with Open in the session. */
export default function InboxItemRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[]; item?: string | string[] }>();
  const parsed = parseInboxItemParams(params);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { inbox, decide, undo, viewOf, decidedItem, isOffline } = useInboxContext();
  const [now, setNow] = useState(() => Date.now());
  const [undoFailed, setUndoFailed] = useState(false);
  const runUndo = async (target: MergedInboxItem) => {
    setUndoFailed(false);
    // A failed Undo leaves the answer in effect: say so and keep Undo for another try.
    if ((await undo(target)) === "failed") setUndoFailed(true);
  };
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const live = parsed ? [...inbox.merged.needsYou, ...inbox.merged.earlier].find((candidate) => candidate.computerId === parsed.computerId && candidate.id === parsed.itemId) : undefined;
  // After a decision the refresh may drop the row; keep showing it while Undo is possible.
  const item = live ?? (parsed ? decidedItem(parsed.computerId, parsed.itemId) : undefined);
  const view = item ? viewOf(item) : undefined;
  // M17.4: Always allow, when mission control knows the pending permission behind this approval.
  const mission = useHomeMissionActivity();
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const pending = item?.approval ? pendingPermissionFor(mission.approvals, item.approval.approvalId) : null;
  const allow = async (scope: "agent" | "project") => {
    if (!pending || !mission.home) return;
    await mission.createRule(pending, scope);
    setAlwaysAllow(false);
    void inbox.refresh();
    router.back();
  };
  const computerState = parsed ? inbox.states[parsed.computerId] : undefined;
  const openSession = () => {
    if (item?.sessionRef) router.push(sessionHref(item.computerId, item.sessionRef) as never);
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <PressableScale accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}>
          <Icon icon={BackIcon} size={22} />
        </PressableScale>
      </View>
      {!item && computerState?.kind !== "ok" ? (
        // Not answered yet, or the computer could not be asked: never claim the item is gone.
        computerState?.kind === "loading" || (!computerState && !inbox.inventoryFailed) ? (
          <MEmptyState testID="inbox-item-checking" title="Checking…" description="Asking the computer about this item." />
        ) : (
          <MEmptyState testID="inbox-item-unreachable" title="Can't check this item right now" description="The computer didn't answer. It may still need you." actionLabel="Try again" onAction={() => void inbox.refresh()} />
        )
      ) : !item ? (
        <MEmptyState testID="inbox-item-gone" title="This item is no longer waiting" description="It was answered or cleared on another device." actionLabel="Back to Inbox" onAction={() => router.back()} />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          {view?.phase === "elsewhere" ? <MBanner testID="inbox-item-elsewhere" tone="info" message={elsewhereMessage(view)} /> : null}
          {view?.phase === "applied" ? (
            <MBanner
              testID="inbox-item-applied"
              tone="info"
              message={view.undo === "gone" && view.decisionId ? "Already applied. The agent acted on it." : `${optionLabel(view.option)}. The agent continues.`}
              actionLabel={view.undo === "available" ? "Undo" : undefined}
              onAction={view.undo === "available" ? () => void runUndo(item) : undefined}
            />
          ) : null}
          {undoFailed ? <MBanner testID="inbox-item-undo-failed" tone="error" message="Couldn't undo. Your answer still stands; try again." /> : null}
          {view?.phase === "failed" ? <MBanner testID="inbox-item-failed" tone="error" message="Couldn't send your answer. Try again." /> : null}
          {view?.phase === "changed" ? <MBanner testID="inbox-item-changed" tone="info" message="This request changed. Look again before you answer." /> : null}
          {item.approval && view?.phase !== "applied" && view?.phase !== "elsewhere" ? (
            <MApprovalCard
              title={item.title}
              who={[item.actor.name, item.actor.harness, item.computerLabel].filter(Boolean).join(" · ")}
              approval={item.approval}
              now={now}
              offline={isOffline(item.computerId)}
              busy={view?.phase === "sending"}
              onDecide={(option) => void decide(item, option)}
              onOpen={openSession}
            />
          ) : null}
          {item.approval && pending && mission.home && !isOffline(item.computerId) && view?.phase !== "applied" && view?.phase !== "elsewhere" ? (
            <Button testID="inbox-item-always-allow" label="Always allow…" variant="ghost" fullWidth onPress={() => setAlwaysAllow(true)} />
          ) : null}
          {pending ? <AlwaysAllowSheet visible={alwaysAllow} pending={pending} onClose={() => setAlwaysAllow(false)} onAllow={allow} /> : null}
          {!item.approval ? (
            // An expired approval becomes a question that keeps its request as the preview: never record it.
            <MaskedView testID="inbox-item-private" style={styles.ask}>
              <Text accessibilityRole="header" style={styles.title}>{item.title}</Text>
              {item.preview ? <Text style={styles.preview}>{item.preview}</Text> : null}
              <Text style={styles.who}>{[item.actor.name, item.actor.harness, item.computerLabel].filter(Boolean).join(" · ")}</Text>
            </MaskedView>
          ) : null}
          {item.sessionRef ? <Button testID="inbox-item-open" label="Open the session" variant="outline" onPress={openSession} /> : null}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  header: { flexDirection: "row", paddingHorizontal: theme.v2.space[8] },
  back: { width: mTokens.touch, height: mTokens.touch, alignItems: "center", justifyContent: "center" },
  content: { padding: mTokens.margin, gap: theme.v2.space[12] },
  ask: { gap: theme.v2.space[8] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  preview: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  who: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
}));
