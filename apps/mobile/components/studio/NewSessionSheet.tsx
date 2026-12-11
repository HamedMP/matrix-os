import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button, Chip, Sheet } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import type { StudioComputer } from "@/lib/studio/model";

export type NewSessionKind = "agent" | "terminal" | "chat";

const KINDS: { kind: NewSessionKind; label: string; detail: string }[] = [
  { kind: "agent", label: "Agent", detail: "An agent works on a task in a tab" },
  { kind: "terminal", label: "Terminal", detail: "A shell on the computer" },
  { kind: "chat", label: "Chat", detail: "Talk to Matrix" },
];

export interface NewSessionSheetProps {
  visible: boolean;
  computers: readonly StudioComputer[];
  defaultComputerId: string | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onStart: (kind: NewSessionKind, computerId: string) => void;
}

/** M2.11 New session sheet (`3216:2170`): Agent, Terminal or Chat; computer defaults to the last used; Start at the bottom. */
export function NewSessionSheet({ visible, computers, defaultComputerId, busy, error, onClose, onStart }: NewSessionSheetProps) {
  const available = computers.filter((computer) => computer.availability === "available");
  const [kind, setKind] = useState<NewSessionKind>("terminal");
  const [picked, setPicked] = useState<string | null>(null);
  // A pick that went offline or away no longer counts: fall back to a computer that can start.
  const pickedAvailable = picked !== null && available.some((c) => c.id === picked) ? picked : null;
  const computerId = pickedAvailable ?? (available.some((c) => c.id === defaultComputerId) ? defaultComputerId : available[0]?.id ?? null);
  return (
    <Sheet visible={visible} onClose={onClose} testID="new-session-sheet">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>New session</Text>
        <Text style={styles.label}>What</Text>
        <View style={styles.row}>
          {KINDS.map((entry) => (
            <Chip key={entry.kind} testID={`new-session-kind-${entry.kind}`} label={entry.label} selected={kind === entry.kind} onPress={() => setKind(entry.kind)} accessibilityLabel={`${entry.label}: ${entry.detail}`} />
          ))}
        </View>
        <Text style={styles.label}>Where</Text>
        {available.length === 0 ? (
          <Text style={styles.note}>No computer is online right now.</Text>
        ) : (
          <View style={styles.row}>
            {available.map((computer) => (
              <Chip key={computer.id} testID={`new-session-computer-${computer.id}`} label={computer.label} selected={computerId === computer.id} onPress={() => setPicked(computer.id)} />
            ))}
          </View>
        )}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button
          testID="new-session-start"
          label="Start"
          fullWidth
          loading={busy}
          disabled={!computerId || busy}
          onPress={() => {
            if (computerId) onStart(kind, computerId);
          }}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  body: { padding: mTokens.margin, gap: theme.v2.space[12] },
  label: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.v2.space[8] },
  note: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
