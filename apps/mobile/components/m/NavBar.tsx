import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { Icon, PressableScale, type IconData } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

export interface MNavAction {
  icon: IconData;
  label: string;
  onPress: () => void;
}

export interface MNavBarProps {
  title: string;
  subtitle?: string;
  actions?: readonly MNavAction[];
  children?: ReactNode;
}

/** M/Nav bar `3211:167` (Large): actions on top, the large title, then a subtitle line. */
export function MNavBar({ title, subtitle, actions = [], children }: MNavBarProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]}>
      <View style={styles.actions}>
        {actions.map((action) => (
          <PressableScale
            key={action.label}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            onPress={action.onPress}
            style={styles.action}
          >
            <Icon icon={action.icon} size={24} />
          </PressableScale>
        ))}
      </View>
      <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>{title}</Text>
      {subtitle ? <Text testID="m-nav-subtitle" style={styles.subtitle}>{subtitle}</Text> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: {
    paddingHorizontal: mTokens.margin,
    paddingBottom: theme.v2.space[8],
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    minHeight: mTokens.touch,
  },
  action: {
    width: mTokens.touch,
    height: mTokens.touch,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    ...theme.v2.text.title,
    color: theme.v2.colors.textDefault,
  },
  subtitle: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
  },
}));
