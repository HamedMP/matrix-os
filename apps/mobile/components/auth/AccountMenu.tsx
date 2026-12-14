import { Box, DropdownMenu, DropdownMenuItem, HorizontalDivider, Host, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { width } from "@expo/ui/jetpack-compose/modifiers";
import { Fragment, useState } from "react";
import { Pressable, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Icon } from "@/components/ui/Icon";
import { MoreIcon } from "@/components/ui/icons";

import { ACCOUNT_MENU_LABEL, accountMenuItems, type AccountMenuProps } from "./account-menu-actions";

const TARGET = 44;
const MENU_WIDTH = 240;

/**
 * The ··· account menu on Android: Compose's dropdown, anchored to a 44pt
 * button and drawn as the Figma card (240 wide, 14 radius, 44pt rows with a
 * line between them). The button keeps a filled circle while the menu is open.
 */
export function AccountMenu(props: AccountMenuProps) {
  const { theme } = useUnistyles();
  const [open, setOpen] = useState(false);

  return (
    <View style={styles.anchor}>
      <Host style={styles.host}>
        <DropdownMenu
          expanded={open}
          onDismissRequest={() => setOpen(false)}
          color={theme.v2.colors.background}
          cornerRadius={theme.v2.radius.field}
        >
          <DropdownMenu.Trigger>
            <Box />
          </DropdownMenu.Trigger>
          <DropdownMenu.Items>
            {accountMenuItems(props).map((item, index) => (
              <Fragment key={item.key}>
                {index > 0 ? <HorizontalDivider thickness={1} color={theme.v2.colors.controlOutlineBorder} /> : null}
                <DropdownMenuItem
                  // Compose sizes the menu to its widest row.
                  modifiers={[width(MENU_WIDTH)]}
                  elementColors={{ textColor: item.destructive ? theme.v2.colors.danger : theme.v2.colors.textDefault }}
                  onClick={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                >
                  <DropdownMenuItem.Text>
                    <ComposeText style={{ fontSize: 17 }}>{item.label}</ComposeText>
                  </DropdownMenuItem.Text>
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenu.Items>
        </DropdownMenu>
      </Host>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={ACCOUNT_MENU_LABEL}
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
  // The menu opens from the bottom edge of this box, which sits under the button.
  host: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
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
