import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { STUDIO_TABS, type StudioTabRoute } from "@/components/m/tabs";
import { Icon, PressableScale } from "@/components/ui";
import { selectHaptic } from "@/lib/haptics";
import { mTokens } from "@/lib/m-tokens";
import { formatBadgeCount } from "@/lib/studio/model";

/** M/Tab bar `3210:190920`. */
export interface MTabBarProps {
  activeRoute: string;
  /** Called for every press; `wasActive` says the tab was already on screen (pop to its root). */
  onTabPress: (route: StudioTabRoute, wasActive: boolean) => void;
  /** Needs-you count across every computer, shown on Inbox. */
  inboxBadgeCount?: number;
  testID?: string;
}

export function MTabBar({ activeRoute, onTabPress, inboxBadgeCount = 0, testID }: MTabBarProps) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  return (
    <View testID={testID} accessibilityRole="tablist" style={[styles.bar, { paddingBottom: insets.bottom }]}>
      {STUDIO_TABS.map((tab) => {
        const active = tab.route === activeRoute;
        const badge = tab.route === "inbox" ? formatBadgeCount(inboxBadgeCount) : "";
        return (
          <PressableScale
            key={tab.route}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={badge ? `${tab.label}, ${badge} need you` : tab.label}
            onPress={() => {
              if (!active) selectHaptic();
              onTabPress(tab.route, active);
            }}
            style={styles.tab}
          >
            <View style={styles.iconBox}>
              <Icon
                icon={tab.icon}
                size={theme.v2.size.tabIcon}
                color={active ? theme.v2.colors.textDefault : theme.v2.colors.textSubtle}
              />
              {badge ? (
                <View testID={`m-tab-badge-${tab.route}`} style={styles.badge}>
                  <Text style={styles.badgeText}>{badge}</Text>
                </View>
              ) : null}
            </View>
            <Text numberOfLines={1} style={[styles.label, active && styles.labelActive]}>
              {tab.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingTop: theme.v2.space[8],
    borderTopWidth: theme.v2.borderWidth.hairline,
    borderTopColor: theme.v2.colors.borderHairline,
    backgroundColor: theme.v2.colors.background,
  },
  tab: {
    flex: 1,
    minHeight: mTokens.touch,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBox: {
    paddingHorizontal: theme.v2.space[8],
    paddingVertical: theme.v2.space[2],
  },
  badge: {
    position: "absolute",
    top: -theme.v2.space[4],
    right: -theme.v2.space[4],
    minWidth: 18,
    height: 18,
    borderRadius: theme.v2.radius.full,
    paddingHorizontal: theme.v2.space[4],
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.v2.colors.action,
    borderWidth: theme.v2.borderWidth.emphasis,
    borderColor: theme.v2.colors.background,
  },
  badgeText: {
    ...theme.v2.text.microSemiBold,
    color: theme.v2.colors.textInverse,
  },
  label: {
    ...theme.v2.text.micro,
    color: theme.v2.colors.textSubtle,
  },
  labelActive: {
    color: theme.v2.colors.textDefault,
  },
}));
