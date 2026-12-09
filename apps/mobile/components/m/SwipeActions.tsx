import type { ReactNode } from "react";
import { Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { StyleSheet } from "react-native-unistyles";

import { PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

/** Swipe commits at 40% of the action width (spec 2794 MB-S3). */
export const SWIPE_ACTION_WIDTH = 160;
export const SWIPE_COMMIT_FRACTION = 0.4;

export interface MSwipeActionsProps {
  children: ReactNode;
  pinned: boolean;
  onPin: () => void;
  onArchive: () => void;
  enabled?: boolean;
}

/** M/Swipe actions `3211:411`: swipe left for Pin and Archive. */
export function MSwipeActions({ children, pinned, onPin, onArchive, enabled = true }: MSwipeActionsProps) {
  if (!enabled) return <>{children}</>;
  return (
    <ReanimatedSwipeable
      friction={1.5}
      rightThreshold={SWIPE_ACTION_WIDTH * SWIPE_COMMIT_FRACTION}
      overshootRight={false}
      renderRightActions={(_progress, _translation, methods) => (
        <View style={styles.actions}>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={pinned ? "Unpin" : "Pin"}
            onPress={() => {
              methods.close();
              onPin();
            }}
            style={[styles.action, styles.pin]}
          >
            <Text style={styles.label}>{pinned ? "Unpin" : "Pin"}</Text>
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Archive"
            onPress={() => {
              methods.close();
              onArchive();
            }}
            style={[styles.action, styles.archive]}
          >
            <Text style={styles.label}>Archive</Text>
          </PressableScale>
        </View>
      )}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", width: SWIPE_ACTION_WIDTH },
  action: { flex: 1, minHeight: mTokens.touch, alignItems: "center", justifyContent: "center" },
  pin: { backgroundColor: theme.v2.colors.info },
  archive: { backgroundColor: theme.v2.colors.action },
  label: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textInverse },
}));
