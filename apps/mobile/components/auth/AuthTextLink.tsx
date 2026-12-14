import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

const TARGET = 44;

export interface AuthTextLinkProps {
  /** The sentence before the link, such as "New here?". */
  lead?: string;
  link: string;
  onPress: () => void;
  /** `small` sets it in 13pt, for the quieter links. */
  size?: "default" | "small";
  align?: "center" | "start";
}

/**
 * A line of secondary text ending in a link, such as "New here? Create
 * account". The link reaches 44pt tall without moving the line.
 */
export function AuthTextLink({ lead, link, onPress, size = "default", align = "center" }: AuthTextLinkProps) {
  const lineHeight = size === "small" ? 18 : 20;
  const slop = Math.ceil((TARGET - lineHeight) / 2);
  const small = size === "small";

  return (
    <View style={[styles.row, align === "start" && styles.rowStart]}>
      {lead ? <Text style={[styles.lead, small && styles.small]}>{lead}</Text> : null}
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={link}
        onPress={onPress}
        hitSlop={{ top: slop, bottom: slop, left: 8, right: 8 }}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Text style={[styles.link, small && styles.small]}>{link}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    alignItems: "center",
    columnGap: theme.v2.space[4],
  },
  rowStart: {
    justifyContent: "flex-start",
  },
  lead: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
  },
  link: {
    ...theme.v2.text.labelMedium,
    color: theme.v2.colors.textDefault,
  },
  small: {
    fontSize: theme.v2.text.caption.fontSize,
    lineHeight: theme.v2.text.caption.lineHeight,
  },
  pressed: {
    opacity: 0.6,
  },
}));
