import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { tapHaptic } from "@/lib/haptics";
import { mTokens } from "@/lib/m-tokens";
import {
  KEY_A11Y,
  KEY_BAR_PAGES,
  KEY_LABELS,
  KEY_REPEAT_DELAY_MS,
  KEY_REPEAT_INTERVAL_MS,
  REPEATING_KEYS,
  keyBytes,
  type KeyBarKey,
} from "@/lib/session/key-bar";
import { applyTerminalCtrlModifier } from "@/lib/terminal-key-input";

export interface KeyAccessoryBarProps {
  /** Bytes to send to the terminal. */
  onSend: (data: string) => void;
  /** Ctrl armed for the next typed key (filled state); the screen applies it to typed text. */
  ctrlArmed: boolean;
  onCtrlArmedChange: (armed: boolean) => void;
  disabled?: boolean;
  testID?: string;
}

/** M/Key accessory bar `3211:470` (M3.2, M3.4): Page 1 and Page 2, ctrl for one key, held arrows repeat. */
export function KeyAccessoryBar({ onSend, ctrlArmed, onCtrlArmedChange, disabled = false, testID }: KeyAccessoryBarProps) {
  const [page, setPage] = useState(0);
  const repeat = useRef<{ delay: ReturnType<typeof setTimeout> | null; interval: ReturnType<typeof setInterval> | null }>({ delay: null, interval: null });

  const stopRepeat = () => {
    if (repeat.current.delay) clearTimeout(repeat.current.delay);
    if (repeat.current.interval) clearInterval(repeat.current.interval);
    repeat.current = { delay: null, interval: null };
  };
  useEffect(() => stopRepeat, []);

  const press = async (key: KeyBarKey) => {
    if (disabled) return;
    tapHaptic();
    if (key === "page") {
      setPage((current) => (current === 0 ? 1 : 0));
      return;
    }
    if (key === "ctrl") {
      onCtrlArmedChange(!ctrlArmed);
      return;
    }
    if (key === "paste") {
      try {
        const text = await Clipboard.getStringAsync();
        if (text) onSend(text);
      } catch (error: unknown) {
        console.warn("[session] paste failed", error instanceof Error ? error.name : typeof error);
      }
      return;
    }
    const bytes = keyBytes(key);
    if (!bytes) return;
    // Ctrl is for one key: a bar key uses it up without combining.
    if (ctrlArmed) onCtrlArmedChange(false);
    onSend(bytes);
  };

  const startRepeat = (key: KeyBarKey) => {
    if (disabled || !REPEATING_KEYS.has(key)) return;
    const bytes = keyBytes(key);
    if (!bytes) return;
    stopRepeat();
    repeat.current.delay = setTimeout(() => {
      repeat.current.interval = setInterval(() => onSend(bytes), KEY_REPEAT_INTERVAL_MS);
    }, KEY_REPEAT_DELAY_MS);
  };

  const keys = KEY_BAR_PAGES[page] ?? KEY_BAR_PAGES[0]!;
  return (
    <View testID={testID} accessibilityRole="toolbar" style={styles.bar}>
      {keys.map((key) => {
        const armed = key === "ctrl" && ctrlArmed;
        const label = key === "page" ? `${page + 1}/2` : KEY_LABELS[key];
        return (
          <Pressable
            key={key}
            testID={`key-${key}`}
            accessibilityRole="button"
            accessibilityLabel={KEY_A11Y[key]}
            accessibilityState={{ disabled, selected: armed }}
            disabled={disabled}
            onPress={() => void press(key)}
            onPressIn={() => startRepeat(key)}
            onPressOut={stopRepeat}
            style={({ pressed }) => [styles.key, key === "stop" && styles.stop, armed && styles.armed, pressed && styles.pressed]}
          >
            <Text style={[styles.label, key === "stop" && styles.stopLabel, armed && styles.armedLabel]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Applies an armed ctrl to typed text (one key), as the bar's ctrl promises. */
export function applyArmedCtrl(data: string, armed: boolean): { data: string; used: boolean } {
  if (!armed) return { data, used: false };
  const combined = applyTerminalCtrlModifier(data);
  return combined ? { data: combined, used: true } : { data, used: false };
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: "row",
    gap: theme.v2.space[4],
    paddingHorizontal: theme.v2.space[4],
    paddingVertical: theme.v2.space[4],
    backgroundColor: theme.v2.colors.card,
    borderTopWidth: theme.v2.borderWidth.hairline,
    borderTopColor: theme.v2.colors.borderHairline,
  },
  key: {
    flex: 1,
    minHeight: mTokens.touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.v2.radius.badge,
    backgroundColor: theme.v2.colors.background,
  },
  stop: { backgroundColor: theme.v2.colors.danger },
  armed: { backgroundColor: theme.v2.colors.controlPrimary },
  pressed: { opacity: 0.6 },
  label: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textDefault },
  stopLabel: { color: theme.v2.colors.textInverse },
  armedLabel: { color: theme.v2.colors.onControlPrimary },
}));
