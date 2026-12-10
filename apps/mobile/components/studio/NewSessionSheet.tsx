import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { SPAWN_HARNESSES } from "@matrix-os/contracts/mobile";

import { MSegmentedControl } from "@/components/m/SegmentedControl";
import { Button, PressableScale, ProviderLogo, Sheet, StatusDot } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import type { StudioComputer } from "@/lib/studio/model";

export type NewSessionKind = "agent" | "terminal" | "chat";
export type NewSessionHarness = (typeof SPAWN_HARNESSES)[number];

export interface NewSessionChoice {
  kind: NewSessionKind;
  computerId: string;
  harness: NewSessionHarness;
  /** Agent only; empty means the agent waits for its first message. */
  task: string;
}

const KINDS: { id: NewSessionKind; label: string; testID: string }[] = [
  { id: "agent", label: "Agent", testID: "new-session-kind-agent" },
  { id: "terminal", label: "Terminal", testID: "new-session-kind-terminal" },
  { id: "chat", label: "Chat", testID: "new-session-kind-chat" },
];

const HARNESS_LABELS: Record<NewSessionHarness, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi" };

export interface NewSessionSheetProps {
  visible: boolean;
  computers: readonly StudioComputer[];
  defaultComputerId: string | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onStart: (choice: NewSessionChoice) => void;
}

/** M2.11 New session sheet (`3216:2170`): Agent, Terminal or Chat; where; which agent and its task; Start on the computer. */
export function NewSessionSheet({ visible, computers, defaultComputerId, busy, error, onClose, onStart }: NewSessionSheetProps) {
  const { theme } = useUnistyles();
  const available = computers.filter((computer) => computer.availability === "available");
  const [kind, setKind] = useState<NewSessionKind>("agent");
  const [harness, setHarness] = useState<NewSessionHarness>("claude");
  const [task, setTask] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  // A pick that went offline or away no longer counts: fall back to a computer that can start.
  const pickedAvailable = picked !== null && available.some((c) => c.id === picked) ? picked : null;
  const computerId = pickedAvailable ?? (available.some((c) => c.id === defaultComputerId) ? defaultComputerId : available[0]?.id ?? null);
  const computerLabel = available.find((c) => c.id === computerId)?.label;
  return (
    <Sheet visible={visible} onClose={onClose} testID="new-session-sheet">
      <View style={styles.body}>
        <View>
          <Text accessibilityRole="header" style={styles.title}>New session</Text>
          <Text style={styles.subtitle}>Same options as New session on the desktop</Text>
        </View>
        <MSegmentedControl accessibilityLabel="Session kind" options={KINDS} selected={kind} onSelect={setKind} />
        <Text style={styles.label}>Where</Text>
        {available.length === 0 ? (
          <Text style={styles.note}>No computer is online right now.</Text>
        ) : (
          <View accessibilityRole="radiogroup" accessibilityLabel="Computer" style={styles.computers}>
            {available.map((computer) => {
              const selected = computerId === computer.id;
              return (
                <PressableScale
                  key={computer.id}
                  testID={`new-session-computer-${computer.id}`}
                  accessibilityRole="radio"
                  accessibilityLabel={`${computer.label}, Online`}
                  accessibilityState={{ selected }}
                  onPress={() => setPicked(computer.id)}
                  style={[styles.computer, selected && styles.computerSelected]}
                >
                  <Text style={styles.computerLabel} numberOfLines={1}>{computer.label}</Text>
                  <View style={styles.online}>
                    <StatusDot tone="active" />
                    <Text style={styles.onlineLabel}>Online</Text>
                  </View>
                </PressableScale>
              );
            })}
          </View>
        )}
        {kind === "agent" ? (
          <>
            <Text style={styles.label}>Agent</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel="Agent" style={styles.harnesses}>
              {SPAWN_HARNESSES.map((id) => {
                const selected = harness === id;
                return (
                  <PressableScale
                    key={id}
                    testID={`new-session-harness-${id}`}
                    accessibilityRole="radio"
                    accessibilityLabel={HARNESS_LABELS[id]}
                    accessibilityState={{ selected }}
                    onPress={() => setHarness(id)}
                    style={[styles.harness, selected && styles.harnessSelected]}
                  >
                    <ProviderLogo provider={id} size={16} />
                    <Text style={styles.harnessLabel}>{HARNESS_LABELS[id]}</Text>
                  </PressableScale>
                );
              })}
            </View>
            <TextInput
              testID="new-session-task"
              accessibilityLabel="Task"
              value={task}
              onChangeText={setTask}
              maxLength={8_000}
              multiline
              placeholder="What should it do?"
              placeholderTextColor={theme.v2.colors.textTertiary}
              style={styles.input}
            />
          </>
        ) : null}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button
          testID="new-session-start"
          label={computerLabel ? `Start on ${computerLabel}` : "Start"}
          fullWidth
          loading={busy}
          disabled={!computerId || busy}
          onPress={() => {
            if (computerId) onStart({ kind, computerId, harness, task: task.trim() });
          }}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: mTokens.margin, gap: theme.v2.space[12] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  subtitle: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  label: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle },
  computers: { gap: theme.v2.space[8] },
  computer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 52,
    paddingHorizontal: theme.v2.space[12],
    borderRadius: theme.v2.radius.card,
    borderWidth: 1,
    borderColor: theme.v2.colors.borderSubtle,
  },
  computerSelected: { borderColor: theme.v2.colors.textDefault },
  computerLabel: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault, flexShrink: 1 },
  online: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[4] },
  onlineLabel: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  harnesses: { flexDirection: "row", flexWrap: "wrap", gap: theme.v2.space[8] },
  harness: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[6],
    minHeight: 40,
    paddingHorizontal: theme.v2.space[12],
    borderRadius: theme.v2.radius.full,
    borderWidth: 1,
    borderColor: theme.v2.colors.borderSubtle,
  },
  harnessSelected: { borderColor: theme.v2.colors.textDefault, backgroundColor: theme.v2.colors.card },
  harnessLabel: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  input: { ...theme.v2.text.body, minHeight: 72, padding: theme.v2.space[12], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card, color: theme.v2.colors.textDefault },
  note: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
