import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { SPAWN_HARNESSES, spawnTargets, type SpawnTarget } from "@matrix-os/contracts/mobile";

import { Button, Chip, Sheet } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

export interface SpawnChoice {
  target: SpawnTarget;
  harness: (typeof SPAWN_HARNESSES)[number];
  task: string;
  computerId: string | null;
}

/** M3.8 Spawn picker (`3218:191111`): where, which agent, what task; focus stays on the parent. */
export function SpawnPicker({ visible, computers, busy, error, onClose, onSpawn }: {
  visible: boolean;
  computers: readonly { id: string; label: string; online: boolean }[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSpawn: (choice: SpawnChoice) => void;
}) {
  const { theme } = useUnistyles();
  const online = computers.filter((computer) => computer.online);
  const targets = spawnTargets(online.length);
  const [target, setTarget] = useState<SpawnTarget>("tab");
  const [harness, setHarness] = useState<SpawnChoice["harness"]>("claude");
  const [task, setTask] = useState("");
  const [computerId, setComputerId] = useState<string | null>(null);
  return (
    <Sheet visible={visible} onClose={onClose} testID="spawn-picker">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>Spawn an agent</Text>
        <Text style={styles.label}>Where</Text>
        <View style={styles.row}>
          {targets.map((option) => (
            <Chip key={option.target} testID={`spawn-target-${option.target}`} label={option.label} selected={target === option.target} disabled={option.disabled} accessibilityLabel={option.reason ? `${option.label}, ${option.reason}` : option.label} onPress={() => setTarget(option.target)} />
          ))}
        </View>
        {target === "computer" ? (
          <View style={styles.row}>
            {online.map((computer) => <Chip key={computer.id} testID={`spawn-computer-${computer.id}`} label={computer.label} selected={computerId === computer.id} onPress={() => setComputerId(computer.id)} />)}
          </View>
        ) : null}
        <Text style={styles.label}>Agent</Text>
        <View style={styles.row}>
          {SPAWN_HARNESSES.map((name) => <Chip key={name} testID={`spawn-harness-${name}`} label={name} selected={harness === name} onPress={() => setHarness(name)} />)}
        </View>
        <TextInput testID="spawn-task" accessibilityLabel="Task" value={task} onChangeText={setTask} maxLength={4_000} multiline placeholder="What should it do?" placeholderTextColor={theme.v2.colors.textTertiary} style={styles.input} />
        <Text style={styles.note}>It starts in the background; you stay on this session.</Text>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button testID="spawn-start" label="Spawn" fullWidth loading={busy} disabled={busy || (target === "computer" && !computerId)} onPress={() => onSpawn({ target, harness, task: task.trim(), computerId })} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: mTokens.margin, gap: theme.v2.space[12] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  label: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.v2.space[8] },
  input: { ...theme.v2.text.body, minHeight: 72, padding: theme.v2.space[12], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card, color: theme.v2.colors.textDefault },
  note: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
