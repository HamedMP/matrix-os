import { Box, DropdownMenu, DropdownMenuItem, HorizontalDivider, Host, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { width } from "@expo/ui/jetpack-compose/modifiers";
import { Fragment } from "react";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import type { MenuItem } from "./menu-items";

const MENU_WIDTH = 240;
const LABEL_SIZE = 17;
const NOTE_SIZE = 13;

interface DropdownItemsProps {
  open: boolean;
  onClose: () => void;
  items: readonly MenuItem[];
  note?: string;
}

/**
 * Android's menu: Compose's dropdown, drawn as the Figma card (240 wide, 14
 * radius, 44pt rows with a line between them). It covers the view it is in,
 * without taking its touches, and opens from that view's bottom edge.
 */
export function DropdownItems({ open, onClose, items, note }: DropdownItemsProps) {
  const { theme } = useUnistyles();
  const { background, card, controlOutlineBorder, danger, textDefault, textSubtle, textTertiary } = theme.v2.colors;
  // A shadow can't set the menu apart from a dark screen, so its color does.
  const surface = theme.v2.mode === "dark" ? card : background;

  return (
    <Host pointerEvents="none" style={styles.host}>
      <DropdownMenu expanded={open} onDismissRequest={onClose} color={surface} cornerRadius={theme.v2.radius.field}>
        <DropdownMenu.Trigger>
          <Box />
        </DropdownMenu.Trigger>
        <DropdownMenu.Items>
          {items.map((item, index) => (
            <Fragment key={item.key}>
              {index > 0 ? <HorizontalDivider thickness={1} color={controlOutlineBorder} /> : null}
              <DropdownMenuItem
                enabled={!item.disabled}
                // Compose sizes the menu to its widest row.
                modifiers={[width(MENU_WIDTH)]}
                elementColors={{ textColor: item.destructive ? danger : textDefault, disabledTextColor: textTertiary }}
                onClick={() => {
                  onClose();
                  item.onSelect();
                }}
              >
                <DropdownMenuItem.Text>
                  <ComposeText style={{ fontSize: LABEL_SIZE }}>{item.label}</ComposeText>
                </DropdownMenuItem.Text>
              </DropdownMenuItem>
            </Fragment>
          ))}
          {note ? (
            <DropdownMenuItem enabled={false} modifiers={[width(MENU_WIDTH)]} elementColors={{ disabledTextColor: textSubtle }}>
              <DropdownMenuItem.Text>
                <ComposeText style={{ fontSize: NOTE_SIZE }}>{note}</ComposeText>
              </DropdownMenuItem.Text>
            </DropdownMenuItem>
          ) : null}
        </DropdownMenu.Items>
      </DropdownMenu>
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
});
