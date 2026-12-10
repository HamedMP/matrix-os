import { rewindMarkerText, rewindUndoable, type MobileChatRewind } from "@matrix-os/contracts/mobile";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button, Icon, RetryIcon } from "@/components/ui";

export interface RewindMarkerProps {
  rewind: MobileChatRewind;
  /** Brings the hidden messages back. Offered until the next message is sent. */
  onUndo: () => void;
  undoing?: boolean;
}

/** M5.8 `3223:6872`: where a rewind hid messages, with Undo until the next send. */
export function RewindMarker({ rewind, onUndo, undoing = false }: RewindMarkerProps) {
  const { theme } = useUnistyles();
  return (
    <View testID="rewind-marker" style={styles.row}>
      <Icon icon={RetryIcon} size={theme.v2.size.replyActionIcon} color={theme.v2.colors.textSubtle} />
      <Text style={styles.text}>{rewindMarkerText(rewind)}</Text>
      {rewindUndoable(rewind) ? (
        <Button variant="text" label="Undo" loading={undoing} onPress={onUndo} accessibilityLabel="Undo rewind" />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
    borderRadius: theme.v2.radius.field,
    paddingStart: theme.v2.space[12],
    paddingVertical: theme.v2.space[4],
  },
  text: {
    ...theme.v2.text.caption,
    flex: 1,
    color: theme.v2.colors.textSubtle,
  },
}));
