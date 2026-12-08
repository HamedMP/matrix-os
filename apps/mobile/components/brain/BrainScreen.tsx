import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@clerk/clerk-expo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { askOutcome, captureFiledLabel, localStamp, type Ws7AskResult } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { MNavBar } from "@/components/m/NavBar";
import { Button } from "@/components/ui";
import { createCaptureQueue } from "@/lib/brain/capture-queue";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { mTokens } from "@/lib/m-tokens";

function newId(): string {
  return globalThis.crypto.randomUUID();
}

/** M7.1 Brain home (`3226:7639`): Ask first (M7.5), quick capture (MB-B2), then today (M7.6). */
export function BrainScreen({ computerId, computerLabel }: { computerId: string | null; computerLabel: string }) {
  const { theme } = useUnistyles();
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const { userId } = useAuth();
  const [queue] = useState(() => createCaptureQueue(AsyncStorage, userId ?? "self-hosted"));
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<Ws7AskResult | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [filed, setFiled] = useState<{ id: string | null; label: string } | null>(null);
  const [queued, setQueued] = useState(0);
  const today = localStamp(new Date()).localDate;

  const daily = useQuery({
    queryKey: ["brain-daily", computerId, today],
    queryFn: () => client.computer(computerId as string).brain.daily(today),
    enabled: computerId !== null,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  const unsupported = daily.error instanceof FeatureUnsupportedError;

  // Captures saved while the computer was away go out, in order, when the screen is back.
  useEffect(() => {
    if (!computerId || unsupported) return;
    let active = true;
    void queue.replay(async (item) => {
      await client.computer(item.computerId).brain.capture({ clientCaptureId: item.clientCaptureId, text: item.text, channel: "app", localDate: item.localDate, localTime: item.localTime });
    }).then(({ remaining }) => {
      if (active) setQueued(remaining);
    });
    return () => {
      active = false;
    };
  }, [client, computerId, queue, unsupported]);

  const ask = async () => {
    if (!computerId || !question.trim()) return;
    setAsking(true);
    setAskError(null);
    try {
      setAnswer(await client.computer(computerId).brain.ask(question.trim()));
    } catch (error: unknown) {
      console.warn("[brain] ask failed", error instanceof Error ? error.name : typeof error);
      setAskError(error instanceof FeatureUnsupportedError ? `Update Matrix on ${computerLabel} to ask your brain.` : "Couldn't ask your brain. Try again.");
    } finally {
      setAsking(false);
    }
  };

  const capture = async () => {
    const body = text.trim();
    if (!computerId || !body) return;
    const item = { clientCaptureId: newId(), computerId, text: body, ...localStamp(new Date()) };
    setCapturing(true);
    setText("");
    try {
      const saved = await client.computer(computerId).brain.capture({ ...item, channel: "app" });
      setFiled({ id: saved.id, label: captureFiledLabel(saved.targetPath) });
      await queryClient.invalidateQueries({ queryKey: ["brain-daily", computerId] });
    } catch (error: unknown) {
      console.warn("[brain] capture deferred", error instanceof Error ? error.name : typeof error);
      const result = await queue.add(item);
      setQueued(await queue.size());
      setFiled(result === "queued"
        ? { id: null, label: "Saved on this phone. It reaches your brain when the computer is back." }
        : { id: null, label: "Too many captures are waiting. Reconnect to send them." });
    } finally {
      setCapturing(false);
    }
  };

  const outcome = answer ? askOutcome(answer) : null;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <MNavBar title="Brain" subtitle={computerId ? computerLabel : undefined} />
      {!computerId ? <View style={styles.inset}><MBanner tone="info" message="Add a computer to start a brain." /></View> : null}
      {unsupported ? <View style={styles.inset}><MBanner testID="brain-unsupported" tone="info" message={`Update Matrix on ${computerLabel} to use your brain from the phone.`} /></View> : null}
      <View style={styles.block}>
        <TextInput testID="brain-ask-input" accessibilityLabel="Ask your brain" value={question} onChangeText={setQuestion} placeholder="Ask your brain…" placeholderTextColor={theme.v2.colors.textTertiary} style={styles.input} returnKeyType="search" onSubmitEditing={() => void ask()} maxLength={2_000} />
        <Button testID="brain-ask" label="Ask" loading={asking} disabled={!question.trim() || !computerId} onPress={() => void ask()} />
        {askError ? <MBanner tone="error" message={askError} /> : null}
        {outcome ? (
          <View testID="brain-answer" style={styles.card}>
            <Text style={outcome.kind === "answer" ? styles.answer : styles.notice}>{outcome.text}</Text>
            {outcome.kind === "answer" ? (
              <View style={styles.chips}>
                {answer?.sources.map((source) => <Text key={source.n} testID={`brain-source-${source.n}`} style={styles.chip}>{`[${source.n}] ${source.title}`}</Text>)}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      <View style={styles.block}>
        <TextInput testID="brain-capture-input" accessibilityLabel="Quick capture" value={text} onChangeText={setText} placeholder="Capture a thought, a todo, a person…" placeholderTextColor={theme.v2.colors.textTertiary} style={[styles.input, styles.multiline]} multiline maxLength={8_000} />
        <Button testID="brain-capture" label="Capture" variant="secondary" loading={capturing} disabled={!text.trim() || !computerId} onPress={() => void capture()} />
        {filed ? (
          <MBanner
            testID="brain-filed"
            tone="info"
            message={filed.label}
            actionLabel={filed.id ? "Undo" : undefined}
            onAction={filed.id ? () => {
              const id = filed.id;
              setFiled(null);
              if (computerId && id) void client.computer(computerId).brain.undoCapture(id).then(() => queryClient.invalidateQueries({ queryKey: ["brain-daily", computerId] }));
            } : undefined}
          />
        ) : null}
        {queued > 0 ? <Text testID="brain-queued" style={styles.notice}>{`${queued} ${queued === 1 ? "capture is" : "captures are"} waiting on this phone`}</Text> : null}
      </View>
      {daily.data ? (
        <View style={styles.block} testID="brain-today">
          <Text accessibilityRole="header" style={styles.heading}>Today</Text>
          {daily.data.captured.length === 0 && !daily.data.note ? <Text style={styles.notice}>{"Nothing in today's note yet."}</Text> : null}
          {daily.data.captured.slice(-5).reverse().map((item) => <Text key={item.id} style={styles.line} numberOfLines={2}>{`• ${item.text}`}</Text>)}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  content: { paddingBottom: theme.v2.space[24] },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  block: { paddingHorizontal: mTokens.margin, paddingTop: theme.v2.space[12], gap: theme.v2.space[8] },
  input: { ...theme.v2.text.body, minHeight: mTokens.touch, paddingHorizontal: theme.v2.space[12], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card, color: theme.v2.colors.textDefault },
  multiline: { minHeight: 72, paddingTop: theme.v2.space[12] },
  card: { gap: theme.v2.space[8], padding: theme.v2.space[12], borderRadius: mTokens.cardRadius, backgroundColor: theme.v2.colors.card },
  answer: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  notice: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: theme.v2.space[6] },
  chip: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textDefault, paddingHorizontal: theme.v2.space[8], paddingVertical: theme.v2.space[4], borderRadius: theme.v2.radius.full, backgroundColor: theme.v2.colors.controlSecondary },
  heading: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  line: { ...theme.v2.text.label, color: theme.v2.colors.textDefault },
}));
