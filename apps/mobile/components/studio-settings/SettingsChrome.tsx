import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon";
import { useRouter } from "expo-router";

import { ChevronRightIcon, Icon, IconTile, PressableScale, type IconData } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import { motion } from "@/lib/theme-v2";

export interface SettingsNavAction {
  icon: IconData;
  label: string;
  onPress: () => void;
}

export interface StudioSettingsScreenProps {
  /** The screen this one returns to, shown beside the back chevron ("More", "Settings"). */
  backLabel: string;
  title: string;
  subtitle?: string;
  actions?: readonly SettingsNavAction[];
  /** False when the content scrolls itself (a list or an existing settings view). */
  scroll?: boolean;
  children: ReactNode;
}

/** M12 Settings page chrome: a back link, actions, the large title, its subtitle, then the content. */
export function StudioSettingsScreen({ backLabel, title, subtitle, actions = [], scroll = true, children }: StudioSettingsScreenProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const header = (
    <View style={[styles.header, { paddingTop: insets.top }]}>
      <View style={styles.navLine}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`Back to ${backLabel}`}
          onPress={() => router.back()}
          style={styles.back}
        >
          <Icon icon={ArrowLeft01Icon} size={20} />
          <Text style={styles.backLabel}>{backLabel}</Text>
        </PressableScale>
        <View style={styles.actions}>
          {actions.map((action) => (
            <PressableScale key={action.label} accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} style={styles.action}>
              <Icon icon={action.icon} size={24} />
            </PressableScale>
          ))}
        </View>
      </View>
      <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>{title}</Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
    </View>
  );
  if (!scroll) {
    return <View style={styles.screen}>{header}<View style={styles.fill}>{children}</View></View>;
  }
  return (
    <ScrollView style={styles.screen} contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + mTokens.margin }]}>
      {header}
      <View style={styles.body}>{children}</View>
    </ScrollView>
  );
}

/** A grouped, rounded card; a hairline divides each row from the next. */
export function SettingsCard({ children, testID }: { children: ReactNode; testID?: string }) {
  const rows = Children.toArray(children);
  return (
    <View testID={testID} style={styles.card}>
      {rows.map((row, index) => (
        // Children.toArray gives every element child its own stable key.
        <Fragment key={isValidElement(row) ? row.key : String(row)}>
          {index > 0 ? <View style={styles.divider} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

export function SettingsSectionTitle({ children }: { children: string }) {
  return <Text accessibilityRole="header" style={styles.sectionTitle}>{children}</Text>;
}

export interface SettingsLinkRowProps {
  label: string;
  icon?: IconData;
  /** A custom leading element (a logo); replaces the icon tile. */
  leading?: ReactNode;
  detail?: string;
  value?: string;
  valueTone?: "default" | "action";
  /** Without it the row is read-only and draws no chevron. */
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
}

/** A settings row: icon tile, label (and detail), trailing value, chevron. Read as "Open <label>". */
export function SettingsLinkRow({ label, icon, leading, detail, value, valueTone = "default", onPress, accessibilityLabel, testID }: SettingsLinkRowProps) {
  const { theme } = useUnistyles();
  const content = (
    <>
      {leading ?? (icon ? <IconTile icon={icon} size={36} tone="subtle" /> : null)}
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={styles.rowLabel}>{label}</Text>
        {detail ? <Text numberOfLines={2} style={styles.rowDetail}>{detail}</Text> : null}
      </View>
      {value ? <Text numberOfLines={1} style={[styles.rowValue, valueTone === "action" && styles.rowValueAction]}>{value}</Text> : null}
      {onPress ? <Icon icon={ChevronRightIcon} size={18} color={theme.v2.colors.textTertiary} /> : null}
    </>
  );
  if (!onPress) {
    return <View testID={testID} accessibilityLabel={accessibilityLabel} style={styles.row}>{content}</View>;
  }
  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `Open ${label}`}
      onPress={onPress}
      pressedScale={motion.rowPressScale}
      style={styles.row}
    >
      {content}
    </PressableScale>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  header: { paddingHorizontal: mTokens.margin, paddingBottom: theme.v2.space[12] },
  navLine: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: mTokens.touch },
  back: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[4], minHeight: mTokens.touch, paddingRight: theme.v2.space[8] },
  backLabel: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  actions: { flexDirection: "row" },
  action: { width: mTokens.touch, height: mTokens.touch, alignItems: "center", justifyContent: "center" },
  title: { ...theme.v2.text.title, color: theme.v2.colors.textDefault },
  subtitle: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle, marginTop: theme.v2.space[2] },
  body: { paddingHorizontal: mTokens.margin, gap: theme.v2.space[16] },
  card: {
    borderRadius: mTokens.cardRadius,
    borderWidth: 1,
    borderColor: theme.v2.colors.borderHairline,
    backgroundColor: theme.v2.colors.background,
    overflow: "hidden",
  },
  divider: { height: 1, backgroundColor: theme.v2.colors.borderHairline },
  sectionTitle: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle, marginBottom: -theme.v2.space[8] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[12],
    minHeight: mTokens.touch + theme.v2.space[6],
    paddingHorizontal: theme.v2.space[16],
    paddingVertical: theme.v2.space[10],
  },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  rowDetail: { ...theme.v2.text.caption, color: theme.v2.colors.textSubtle, marginTop: theme.v2.space[2] },
  rowValue: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle, flexShrink: 1, maxWidth: "50%" },
  rowValueAction: { color: theme.v2.colors.action },
}));
