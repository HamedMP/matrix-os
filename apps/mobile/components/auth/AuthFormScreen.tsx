import type { ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Icon } from "@/components/ui/Icon";
import { AndroidBackIcon, BackIcon } from "@/components/ui/icons";

// From the top of the safe area: the back icon sits 14pt down, the form 66pt.
const BACK_ICON_TOP = 14;
const BODY_TOP = 66;
const BACK_TARGET = 44;
const BACK_ICON_SIZE = 24;
// The icon sits 16pt from the edge, centred in its 44pt target.
const BACK_LEFT = 16 - (BACK_TARGET - BACK_ICON_SIZE) / 2;

export interface AuthFormScreenProps {
  title: string;
  /** A line of secondary text, or a node of its own (such as text with a link). */
  subtitle?: ReactNode;
  /** Shows the back button. `null` when there is nowhere to go back to. */
  onBack: (() => void) | null;
  children: ReactNode;
  testID?: string;
}

/**
 * A signed-out form: a back button, a left-aligned header, then the fields
 * and buttons, 24pt apart, scrolling clear of the keyboard.
 */
export function AuthFormScreen({ title, subtitle, onBack, children, testID }: AuthFormScreenProps) {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();

  return (
    <View style={styles.screen}>
      <KeyboardAwareScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        bottomOffset={theme.v2.space[24]}
        contentContainerStyle={styles.scroll}
      >
        <View
          testID={testID ? `${testID}-body` : undefined}
          style={[styles.body, { paddingTop: insets.top + BODY_TOP, paddingBottom: insets.bottom + theme.v2.space[24] }]}
        >
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            {typeof subtitle === "string" ? <Text style={styles.subtitle}>{subtitle}</Text> : subtitle}
          </View>
          {children}
        </View>
      </KeyboardAwareScrollView>
      {onBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
          style={({ pressed }) => [
            styles.back,
            { top: insets.top + BACK_ICON_TOP - (BACK_TARGET - BACK_ICON_SIZE) / 2 },
            pressed && styles.pressed,
          ]}
        >
          <Icon
            icon={Platform.OS === "android" ? AndroidBackIcon : BackIcon}
            size={BACK_ICON_SIZE}
            color={theme.v2.colors.textDefault}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.colors.background,
  },
  scroll: {
    flexGrow: 1,
  },
  body: {
    flexGrow: 1,
    paddingHorizontal: theme.v2.space[20],
    gap: theme.v2.space[24],
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
  },
  header: {
    gap: theme.v2.space[8],
  },
  title: {
    fontFamily: theme.v2.typography.h3.fontFamily,
    fontSize: theme.v2.typography.h3.fontSize,
    lineHeight: theme.v2.typography.h3.lineHeight,
    letterSpacing: theme.v2.typography.h3.letterSpacing,
    color: theme.v2.colors.textDefault,
  },
  subtitle: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
  },
  back: {
    position: "absolute",
    left: BACK_LEFT,
    width: BACK_TARGET,
    height: BACK_TARGET,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.6,
  },
}));
