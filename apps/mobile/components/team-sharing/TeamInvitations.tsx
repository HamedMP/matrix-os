import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import ChevronRightIcon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import { MOBILE_SHARING_COPY, type MobileInvitationView } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { Button } from "@/components/ui";
import { Icon } from "@/components/ui/Icon";
import { AnalyticsMask } from "@/lib/analytics";
import { mTokens } from "@/lib/m-tokens";

const MaskedView = AnalyticsMask as unknown as typeof View;

export interface TeamInvitationsProps {
  views: readonly MobileInvitationView[];
  deciding: string | null;
  error: string | null;
  onDecide: (view: MobileInvitationView, choice: "accept" | "decline") => void;
}

function Avatar({ initial, size }: { initial: string; size: number }) {
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={styles.avatarText}>{initial}</Text>
    </View>
  );
}

/** One invitation, open: who, what, where, what you'll get, the phone note, Decline and Accept (100.10 frame 1). */
function InvitationCard({ view, busy, onDecide }: { view: MobileInvitationView; busy: boolean; onDecide: TeamInvitationsProps["onDecide"] }) {
  return (
    <MaskedView style={styles.card} testID={`invitation-${view.key}`}>
      <View style={styles.headRow}>
        <Avatar initial={view.initial} size={30} />
        <View style={styles.flex}>
          <Text accessibilityRole="header" style={styles.title}>{view.title}</Text>
          <View style={styles.tags}>
            {view.role ? <Text style={styles.roleTag}>{view.role}</Text> : null}
            <Text style={styles.kind}>{view.kind}</Text>
          </View>
        </View>
      </View>
      <Text style={styles.where}>{view.where}</Text>
      <View style={styles.box}>
        <Text style={styles.boxTitle}>{MOBILE_SHARING_COPY.whatYoullGet}</Text>
        <Text style={styles.body}>{view.whatYoullGet}</Text>
      </View>
      <View style={styles.box}>
        <Text style={styles.body}>{view.note}</Text>
      </View>
      {view.decision ? (
        <View style={styles.actions}>
          {view.canDecline ? (
            <View style={styles.flex}>
              <Button testID={`invitation-decline-${view.key}`} label={MOBILE_SHARING_COPY.decline} variant="secondary" fullWidth disabled={busy} onPress={() => onDecide(view, "decline")} />
            </View>
          ) : null}
          <View style={styles.flex}>
            <Button testID={`invitation-accept-${view.key}`} label={MOBILE_SHARING_COPY.accept} fullWidth loading={busy} disabled={busy} onPress={() => onDecide(view, "accept")} />
          </View>
        </View>
      ) : null}
    </MaskedView>
  );
}

/** A folded invitation: one line and a chevron; tapping opens it. */
function InvitationRow({ view, onOpen }: { view: MobileInvitationView; onOpen: () => void }) {
  const { theme } = useUnistyles();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={view.title} onPress={onOpen} style={styles.row} testID={`invitation-row-${view.key}`}>
      <Avatar initial={view.initial} size={26} />
      <View style={styles.flex}>
        <Text style={styles.rowTitle}>{view.title}</Text>
        <Text style={styles.where}>{[view.kind, view.role, view.where.replace(/^On [^·]+· /, "")].filter(Boolean).join(" · ")}</Text>
      </View>
      <Icon icon={ChevronRightIcon} size={14} color={theme.v2.colors.textTertiary} />
    </Pressable>
  );
}

/** Figma 100.10 frame 1 on Native: the Inbox's Invitations section. Nothing opens before Accept. */
export function TeamInvitations({ views, deciding, error, onDecide }: TeamInvitationsProps) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  if (views.length === 0) return null;
  const open = views.find((view) => view.key === openKey) ?? views[0]!;
  return (
    <View style={styles.section} testID="team-invitations">
      <Text style={styles.sectionTitle}>{MOBILE_SHARING_COPY.invitations}</Text>
      {error ? <MBanner tone="info" message={error} /> : null}
      {views.map((view) => view.key === open.key
        ? <InvitationCard key={view.key} view={view} busy={deciding === view.key} onDecide={onDecide} />
        : <InvitationRow key={view.key} view={view} onOpen={() => setOpenKey(view.key)} />)}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.v2.space[10], paddingHorizontal: mTokens.margin, paddingBottom: theme.v2.space[12] },
  sectionTitle: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle },
  card: { gap: theme.v2.space[10], padding: mTokens.margin, borderRadius: mTokens.cardRadius, borderWidth: 1, borderColor: theme.v2.colors.borderHairline, backgroundColor: theme.v2.colors.background },
  headRow: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[10] },
  avatar: { alignItems: "center", justifyContent: "center", backgroundColor: theme.v2.colors.controlSecondary },
  avatarText: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  flex: { flex: 1 },
  title: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  tags: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[6], marginTop: theme.v2.space[2] },
  roleTag: { ...theme.v2.text.caption, color: theme.v2.colors.textDefault, paddingHorizontal: theme.v2.space[4], borderRadius: 4, backgroundColor: theme.v2.colors.controlSecondary, overflow: "hidden" },
  kind: { ...theme.v2.text.caption, color: theme.v2.colors.textSubtle },
  where: { ...theme.v2.text.caption, color: theme.v2.colors.textSubtle },
  box: { gap: theme.v2.space[4], padding: theme.v2.space[10], borderRadius: 10, backgroundColor: theme.v2.colors.controlSecondary },
  boxTitle: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textDefault },
  body: { ...theme.v2.text.footnote, color: theme.v2.colors.textDefault },
  actions: { flexDirection: "row", gap: theme.v2.space[8] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[10], minHeight: mTokens.rowMinHeight, padding: theme.v2.space[12], borderRadius: mTokens.cardRadius, borderWidth: 1, borderColor: theme.v2.colors.borderHairline },
  rowTitle: { ...theme.v2.text.label, color: theme.v2.colors.textDefault },
}));
