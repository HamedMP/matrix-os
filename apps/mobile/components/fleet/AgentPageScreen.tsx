import { useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  agentPageHeader,
  agentPageRows,
  MENTION_PICKER_FOOTER,
  mentionRow,
  type AgentPageRow,
  type MobileAgentPage,
  type MobileMentionTarget,
} from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button, PressableScale } from "@/components/ui";
import { FeatureUnsupportedError } from "@/lib/client";
import { AnalyticsMask } from "@/lib/analytics";

const MaskedView = AnalyticsMask as unknown as typeof View;

/** The @word being typed at the end of the message, if any. */
function mentionQuery(text: string): string | null {
  const match = /@([\w./-]{1,80})$/.exec(text);
  return match ? match[1]! : null;
}

function PageRow({ row, onOpenAgent }: { row: AgentPageRow; onOpenAgent: (lineageId: string) => void }) {
  switch (row.type) {
    case "envelope":
      return (
        <View style={styles.envelope}>
          <Text style={styles.envelopeHead}>{row.headline}</Text>
          <Text style={styles.envelopeText}>{row.text}</Text>
        </View>
      );
    case "message":
      return <Text style={[styles.message, row.author === "user" && styles.messageUser]}>{row.text}</Text>;
    case "event":
      return (
        <View style={styles.event}>
          <Text style={styles.eventText}>{row.text}</Text>
          {row.meta ? <Text style={[styles.eventMeta, row.state === "failed" && styles.failed]}>{row.meta}</Text> : null}
        </View>
      );
    case "child":
      return (
        <PressableScale accessibilityRole="button" accessibilityLabel={`Open ${row.label}`} onPress={() => onOpenAgent(row.lineageId)} style={styles.card}>
          <Text style={styles.cardTitle}>{row.label}</Text>
          {row.detail ? <Text style={styles.cardDetail}>{row.detail}</Text> : null}
          {row.summary ? <Text style={styles.cardMono}>{row.summary}</Text> : null}
        </PressableScale>
      );
    case "result":
      return (
        <View style={styles.card}>
          <Text style={styles.cardDetail}>{`${row.kind} · ${row.blockId}`}</Text>
          <Text style={styles.cardTitle}>{row.title}</Text>
          <Text style={styles.message}>{row.body}</Text>
        </View>
      );
    case "approval":
      return <Text style={styles.message}>{`${row.title} · ${row.state}`}</Text>;
    case "note":
      return <Text style={styles.eventText}>{row.text}</Text>;
  }
}

/**
 * M17.6 agent page on a phone `3339:224371` on Native: back to the parent, the
 * page's blocks, and a composer with the @-mention picker (M17.7 `3339:224539`).
 */
export function AgentPageScreen({ page, error, mentions, onOpenAgent, onSend, onMentionQuery }: {
  page: MobileAgentPage | undefined;
  error: unknown;
  mentions: readonly MobileMentionTarget[];
  onOpenAgent: (lineageId: string) => void;
  onSend: (text: string, refs: MobileMentionTarget[]) => Promise<void>;
  onMentionQuery: (query: string | null) => void;
}) {
  const { theme } = useUnistyles();
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<MobileMentionTarget[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const header = page ? agentPageHeader(page) : null;
  const query = mentionQuery(text);

  const change = (next: string) => {
    setText(next);
    onMentionQuery(mentionQuery(next));
  };
  const pick = (target: MobileMentionTarget) => {
    change(text.replace(/@[\w./-]{1,80}$/, `${mentionRow(target).insert} `));
    setRefs((current) => (current.some((ref) => ref.lineageId === target.lineageId && ref.blockId === target.blockId) ? current : [...current, target]));
  };
  const send = async () => {
    const message = text.trim();
    if (!message) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSend(message, refs.filter((ref) => message.includes(`@${ref.label}`)));
      setText("");
      setRefs([]);
    } catch (failure: unknown) {
      console.warn("[mobile] page send failed", failure instanceof Error ? failure.name : typeof failure);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <StudioSettingsScreen backLabel={header?.back ?? "Needs you"} title={header?.title ?? ""} subtitle={header?.subtitle} scroll={false}>
      <View style={styles.fill}>
        {header ? <Text style={styles.crumbs}>{header.breadcrumbs}</Text> : null}
        {error ? <MBanner tone={error instanceof FeatureUnsupportedError ? "info" : "error"} message={error instanceof FeatureUnsupportedError ? "Update Matrix on this computer to see agent pages." : "Couldn't load this page."} /> : null}
        {/* Agent pages hold commands, code and paths: never in session replay. */}
        <MaskedView style={styles.fill}>
          <ScrollView contentContainerStyle={styles.blocks}>
            {page?.catchingUp ? <Text style={styles.crumbs}>Catching up…</Text> : null}
            {page ? agentPageRows(page).map((row) => <PageRow key={row.id} row={row} onOpenAgent={onOpenAgent} />) : null}
          </ScrollView>
        </MaskedView>
        {query !== null && mentions.length > 0 ? (
          <View style={styles.picker}>
            {mentions.map((target) => {
              const row = mentionRow(target);
              return (
                <PressableScale key={`${target.lineageId}/${target.blockId ?? ""}`} accessibilityRole="button" accessibilityLabel={`Mention ${row.label}`} onPress={() => pick(target)} style={styles.mention}>
                  <Text style={styles.mentionLabel}>{row.label}</Text>
                  <Text style={styles.cardDetail}>{row.detail}</Text>
                </PressableScale>
              );
            })}
            <Text style={styles.crumbs}>{MENTION_PICKER_FOOTER}</Text>
          </View>
        ) : null}
        {failed ? <Text accessibilityRole="alert" style={styles.failed}>Couldn&apos;t send. Your message is still here.</Text> : null}
        <View style={styles.composer}>
          <TextInput
            accessibilityLabel={`Message ${header?.title ?? "agent"}`}
            value={text}
            onChangeText={change}
            maxLength={8_000}
            multiline
            placeholder="Ask anything"
            placeholderTextColor={theme.v2.colors.textTertiary}
            style={styles.input}
          />
          <Button label="Send" disabled={!text.trim() || busy} loading={busy} onPress={() => void send()} />
        </View>
      </View>
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1, gap: theme.v2.space[8] },
  crumbs: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  blocks: { gap: theme.v2.space[12], paddingBottom: theme.v2.space[12] },
  envelope: { gap: theme.v2.space[4], padding: theme.v2.space[12], borderRadius: theme.v2.radius.card, backgroundColor: theme.v2.colors.card },
  envelopeHead: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.info },
  envelopeText: { ...theme.v2.text.body, color: theme.v2.colors.info },
  message: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  messageUser: { alignSelf: "flex-end" },
  event: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 44 },
  eventText: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  eventMeta: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  failed: { ...theme.v2.text.label, color: theme.v2.colors.danger },
  card: { gap: theme.v2.space[4], padding: theme.v2.space[12], borderRadius: theme.v2.radius.card, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
  cardTitle: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
  cardDetail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  cardMono: { ...theme.v2.text.footnote, color: theme.v2.colors.textDefault, fontFamily: "Menlo" },
  picker: { padding: theme.v2.space[4], borderRadius: theme.v2.radius.field, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle, backgroundColor: theme.v2.colors.background },
  mention: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 44, paddingHorizontal: theme.v2.space[8] },
  mentionLabel: { ...theme.v2.text.label, color: theme.v2.colors.textDefault, fontFamily: "Menlo" },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: theme.v2.space[8] },
  input: { ...theme.v2.text.body, flex: 1, minHeight: 44, padding: theme.v2.space[12], borderRadius: theme.v2.radius.composer, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle, color: theme.v2.colors.textDefault },
}));
