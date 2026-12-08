import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button, Sheet } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

/**
 * M3.7 Steer (`3218:190959`): never kills work. A terminal agent reads the
 * note at its next step (WS-4 send verb); Queue belongs to chat sessions (WS-5).
 */
export function SteerSheet({ visible, busy, error, onClose, onSend }: {
  visible: boolean; busy: boolean; error: string | null; onClose: () => void; onSend: (text: string) => void;
}) {
  const { theme } = useUnistyles();
  const [text, setText] = useState("");
  return (
    <Sheet visible={visible} onClose={onClose} testID="steer-sheet">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>Steer</Text>
        <Text style={styles.note}>The agent keeps working and reads this at its next step.</Text>
        <TextInput
          testID="steer-input"
          accessibilityLabel="Message to the agent"
          value={text}
          onChangeText={setText}
          maxLength={4_000}
          multiline
          placeholder="Tell the agent…"
          placeholderTextColor={theme.v2.colors.textTertiary}
          style={styles.input}
        />
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button testID="steer-send" label="Send" fullWidth loading={busy} disabled={!text.trim() || busy} onPress={() => onSend(text.trim())} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: mTokens.margin, gap: theme.v2.space[12] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  note: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  input: { ...theme.v2.text.body, minHeight: 88, padding: theme.v2.space[12], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card, color: theme.v2.colors.textDefault },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
