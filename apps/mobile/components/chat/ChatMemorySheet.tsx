import type { chatMemoryView } from "@matrix-os/contracts/mobile";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { SettingsSwitchRow } from "@/components/settings/SettingsSurface";
import { Sheet } from "@/components/ui";

export interface ChatMemorySheetProps {
  visible: boolean;
  onClose: () => void;
  view: NonNullable<ReturnType<typeof chatMemoryView>>;
  onSaveChange: (on: boolean) => void;
  saving?: boolean;
}

/** M5.9 `3223:6951`: what this chat keeps, with the per-chat save switch. */
export function ChatMemorySheet({ visible, onClose, view, onSaveChange, saving = false }: ChatMemorySheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} showDragIndicator testID="chat-memory-sheet">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>{view.title}</Text>
        <Text style={styles.subtitle}>{view.subtitle}</Text>
        <SettingsSwitchRow
          title={view.save.title}
          detail={view.save.detail}
          value={view.save.value}
          onValueChange={onSaveChange}
          disabled={saving}
          card
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.v2.space[6],
    paddingHorizontal: theme.v2.space[16],
    paddingTop: theme.v2.space[16],
    paddingBottom: theme.v2.space[24],
  },
  title: {
    ...theme.v2.text.labelMedium,
    color: theme.v2.colors.textDefault,
  },
  subtitle: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
    paddingBottom: theme.v2.space[8],
  },
}));
