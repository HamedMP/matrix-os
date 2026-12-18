import type { ReactNode } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import type { IconData } from "@/components/ui/Icon";
import { IconTile } from "@/components/ui/IconTile";

// From the top of the safe area: the badge starts 176pt down; the menu button 4pt.
const CONTENT_TOP = 176;
const MENU_TOP = 4;
const BADGE_SIZE = 56;

export interface AuthStatusScreenProps {
  title: string;
  body: ReactNode;
  /** The badge's icon. Leave it out with `busy` for a spinner instead. */
  icon?: IconData;
  /** `danger` draws a failure: the badge on the danger surface. */
  tone?: "default" | "danger";
  /** Shows a spinner in place of the badge while something is in progress. */
  busy?: boolean;
  /** Content under the text, such as a checklist. */
  children?: ReactNode;
  /** Buttons pinned to the bottom, 24pt above the home indicator. */
  actions?: ReactNode;
  /** The ··· account menu, at the top right. */
  menu?: ReactNode;
  testID?: string;
}

/**
 * A signed-in state that needs a decision or a wait: a badge, a centred title
 * and body, optional content, and the actions at the bottom.
 */
export function AuthStatusScreen({
  title,
  body,
  icon,
  tone = "default",
  busy = false,
  children,
  actions,
  menu,
  testID,
}: AuthStatusScreenProps) {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const id = (part: string) => (testID ? `${testID}-${part}` : undefined);

  return (
    <View style={styles.screen}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        alwaysBounceVertical={false}
      >
        <View testID={id("content")} style={[styles.content, { paddingTop: insets.top + CONTENT_TOP }]}>
          {busy || !icon ? (
            <View
              testID={id("spinner")}
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel={title}
              style={styles.spinner}
            >
              <ActivityIndicator color={theme.v2.colors.textDefault} />
            </View>
          ) : (
            <IconTile testID={id("badge")} icon={icon} size={BADGE_SIZE} tone={tone} />
          )}
          <View style={styles.text}>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Text style={styles.body}>{body}</Text>
          </View>
          {children}
        </View>
        {actions ? (
          <View testID={id("actions")} style={[styles.actions, { paddingBottom: insets.bottom + theme.v2.space[24] }]}>
            {actions}
          </View>
        ) : null}
      </ScrollView>
      {menu ? (
        <View testID={id("menu")} style={[styles.menu, { top: insets.top + MENU_TOP }]}>
          {menu}
        </View>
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
    justifyContent: "space-between",
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
  },
  content: {
    alignItems: "center",
    gap: theme.v2.space[20],
    paddingHorizontal: theme.v2.space[20],
  },
  spinner: {
    width: BADGE_SIZE,
    height: BADGE_SIZE,
    borderRadius: theme.v2.radius.full,
    backgroundColor: theme.v2.colors.card,
    alignItems: "center",
    justifyContent: "center",
  },
  text: {
    alignSelf: "stretch",
    gap: theme.v2.space[8],
  },
  title: {
    fontFamily: theme.v2.typography.h3.fontFamily,
    fontSize: theme.v2.typography.h3.fontSize,
    lineHeight: theme.v2.typography.h3.lineHeight,
    letterSpacing: theme.v2.typography.h3.letterSpacing,
    color: theme.v2.colors.textDefault,
    textAlign: "center",
  },
  body: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
    textAlign: "center",
  },
  actions: {
    paddingTop: theme.v2.space[24],
    paddingHorizontal: theme.v2.space[20],
    gap: theme.v2.space[12],
  },
  menu: {
    position: "absolute",
    right: theme.v2.space[12],
  },
}));
