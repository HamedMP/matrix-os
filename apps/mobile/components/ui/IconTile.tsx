import { View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Icon, type IconData } from "./Icon";

export type IconTileSize = 36 | 40 | 44 | 52 | 56;

export interface IconTileProps {
  icon: IconData;
  size: IconTileSize;
  /** `circle` rounds the tile fully whatever its size. The 40 and 56 tiles are circles unless told otherwise. */
  shape?: "rounded" | "circle";
  iconSize?: number;
  /**
   * `subtle` draws the icon in the secondary text colour. `danger` draws it in
   * the danger colour on the danger surface, for a failure.
   */
  tone?: "default" | "subtle" | "danger";
  testID?: string;
}

const ICON_SIZE: Record<IconTileSize, number> = { 36: 18, 40: 18, 44: 22, 52: 24, 56: 24 };

/** A card-coloured ground behind an icon, used as the leading element of a row. */
export function IconTile({
  icon,
  size,
  shape,
  iconSize,
  tone = "default",
  testID,
}: IconTileProps) {
  const { theme } = useUnistyles();
  const iconColor =
    tone === "subtle" ? theme.v2.colors.textSubtle : tone === "danger" ? theme.v2.colors.danger : theme.v2.colors.textDefault;
  // The 40 and 56 tiles are circles unless told otherwise.
  const circle = shape ? shape === "circle" : size === 40 || size === 56;

  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.tile,
        styles[`size${size}`],
        circle && styles.circle,
        tone === "danger" && styles.danger,
        { width: size, height: size },
      ]}
    >
      <Icon icon={icon} size={iconSize ?? ICON_SIZE[size]} color={iconColor} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  tile: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.v2.colors.card,
  },
  size36: {
    borderRadius: theme.v2.radius.control,
  },
  size40: {
    borderRadius: theme.v2.radius.card,
  },
  size44: {
    borderRadius: theme.v2.radius.card,
  },
  size52: {
    borderRadius: theme.v2.radius.field,
  },
  size56: {
    borderRadius: theme.v2.radius.full,
  },
  circle: {
    borderRadius: theme.v2.radius.full,
  },
  danger: {
    backgroundColor: theme.v2.colors.dangerSurface,
  },
}));
