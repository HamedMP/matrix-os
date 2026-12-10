import { steerModes, type AgentNode, type SteerMode } from "@matrix-os/contracts/mobile";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button, PressableScale, Sheet } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

/**
 * M3.7 Steer (`3218:190959`): never kills work. Steer now goes to this agent
 * at its next step (WS-4 send verb); Send to all goes to every child still
 * running (`agents.broadcast`). Queue belongs to chat sessions (WS-5).
 */
export function SteerSheet({ visible, name, childNodes = [], initialMode = "now", busy, error, onClose, onSend }: {
  visible: boolean;
  /** The session's agent, as "Steer fix-ci" names it. */
  name?: string;
  childNodes?: readonly AgentNode[];
  initialMode?: SteerMode;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSend: (text: string, mode: SteerMode) => void;
}) {
  const { theme } = useUnistyles();
  const [text, setText] = useState("");
  const modes = steerModes(childNodes);
  const [mode, setMode] = useState<SteerMode>(initialMode);
  useEffect(() => { if (visible) setMode(initialMode); }, [visible, initialMode]);
  const chosen = modes.some((option) => option.mode === mode) ? mode : "now";
  return (
    <Sheet visible={visible} onClose={onClose} testID="steer-sheet">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>{name ? `Steer ${name}` : "Steer"}</Text>
        <Text style={styles.note}>The agent keeps working and reads this at its next step.</Text>
        <View accessibilityRole="radiogroup" style={styles.modes}>
          {modes.map((option) => (
            <PressableScale
              key={option.mode}
              testID={`steer-mode-${option.mode}`}
              accessibilityRole="radio"
              accessibilityLabel={option.title}
              accessibilityState={{ checked: chosen === option.mode }}
              onPress={() => setMode(option.mode)}
              style={[styles.mode, chosen === option.mode && styles.modeChosen]}
            >
              <Text style={styles.modeTitle}>{option.title}</Text>
              <Text style={styles.note}>{option.detail}</Text>
            </PressableScale>
          ))}
        </View>
        <TextInput
          testID="steer-input"
          accessibilityLabel="Message to the agent"
          value={text}
          onChangeText={setText}
          maxLength={chosen === "all" ? 2_000 : 4_000}
          multiline
          placeholder="Tell the agent…"
          placeholderTextColor={theme.v2.colors.textTertiary}
          style={styles.input}
        />
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button testID="steer-send" label="Send" fullWidth loading={busy} disabled={!text.trim() || busy} onPress={() => onSend(text.trim(), chosen)} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: mTokens.margin, gap: theme.v2.space[12] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  note: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  modes: { borderRadius: theme.v2.radius.field, borderWidth: theme.v2.borderWidth.hairline, borderColor: theme.v2.colors.borderSubtle, overflow: "hidden" },
  mode: { paddingHorizontal: theme.v2.space[12], paddingVertical: theme.v2.space[10], gap: theme.v2.space[2] },
  modeChosen: { backgroundColor: theme.v2.colors.controlSecondary },
  modeTitle: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  input: { ...theme.v2.text.body, minHeight: 88, padding: theme.v2.space[12], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card, color: theme.v2.colors.textDefault },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
