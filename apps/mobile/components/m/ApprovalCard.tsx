import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui";
import { AnalyticsMask } from "@/lib/analytics";
import type { ApprovalOption, InboxApproval } from "@/lib/inbox/contract";
import { mTokens } from "@/lib/m-tokens";

// The mask is a View that also hides its contents from session replay; typed as one so it takes a testID.
const MaskedView = AnalyticsMask as unknown as typeof View;

export interface MApprovalCardProps {
  title: string;
  who: string;
  approval: InboxApproval;
  now: number;
  /** "Reconnect to approve" when the phone is offline: nothing is queued (MB-I4). */
  offline: boolean;
  busy: boolean;
  onDecide: (option: ApprovalOption) => void;
  onOpen: () => void;
}

function remaining(expiresAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** M/Approval card `3212:226557` (M4.4–M4.6): what exactly is asked, bound to this prompt, Deny and Approve pinned. */
export function MApprovalCard({ title, who, approval, now, offline, busy, onDecide, onOpen }: MApprovalCardProps) {
  const expired = approval.expiresAt <= now;
  return (
    <View style={styles.card} testID="approval-card">
      {/* The request can hold commands, paths and URLs: never in session replay. */}
      <MaskedView testID="approval-private">
        <Text accessibilityRole="header" style={styles.title}>{title}</Text>
        <Text style={styles.who}>{who}</Text>
        <Text style={styles.summary}>{approval.actionSummary}</Text>
      </MaskedView>
      <Text style={styles.binding} testID="approval-binding">
        {expired
          ? "The agent stopped waiting. Answer in the pane."
          : `Bound to this exact prompt · gen ${approval.sessionGeneration} · ${approval.actionDigest.slice(0, 8)} · expires in ${remaining(approval.expiresAt, now)}`}
      </Text>
      {expired ? (
        <Button testID="approval-open" label="Open" fullWidth onPress={onOpen} />
      ) : offline ? (
        <Text testID="approval-offline" style={styles.offline}>Reconnect to approve</Text>
      ) : (
        <View style={styles.actions}>
          {approval.options.includes("deny") ? (
            <View style={styles.flex}><Button testID="approval-deny" label="Deny" variant="outline" fullWidth disabled={busy} onPress={() => onDecide("deny")} /></View>
          ) : null}
          {approval.options.includes("allow_session") ? (
            <View style={styles.flex}><Button testID="approval-allow-session" label="For this chat" variant="secondary" fullWidth disabled={busy} onPress={() => onDecide("allow_session")} /></View>
          ) : null}
          {approval.options.includes("allow_once") ? (
            <View style={styles.flex}><Button testID="approval-approve" label="Approve" fullWidth disabled={busy} onPress={() => onDecide("allow_once")} /></View>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { gap: theme.v2.space[8], padding: mTokens.margin, borderRadius: mTokens.cardRadius, backgroundColor: theme.v2.colors.card },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  who: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  summary: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  binding: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary },
  offline: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textSubtle, textAlign: "center", paddingVertical: theme.v2.space[12] },
  actions: { flexDirection: "row", gap: theme.v2.space[8] },
  flex: { flex: 1 },
}));
