import { useState } from "react";
import { Pressable, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { DropdownItems } from "./DropdownItems";
import { Icon } from "./Icon";
import { MoreIcon } from "./icons";
import type { MoreMenuProps } from "./menu-items";

const TARGET = 44;

/** The ··· menu on Android: a 44pt button that keeps a filled circle while its dropdown is open. */
export function MoreMenu({ label, items, note }: MoreMenuProps) {
  const { theme } = useUnistyles();
  const [open, setOpen] = useState(false);

  return (
    <View style={styles.anchor}>
      <DropdownItems open={open} onClose={() => setOpen(false)} items={items} note={note} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.button, open && styles.open, pressed && styles.pressed]}
      >
        <Icon icon={MoreIcon} size={24} color={theme.v2.colors.textDefault} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  anchor: {
    width: TARGET,
    height: TARGET,
  },
  button: {
    width: TARGET,
    height: TARGET,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.v2.radius.full,
  },
  open: {
    backgroundColor: theme.v2.colors.chip,
  },
  pressed: {
    opacity: 0.6,
  },
}));
