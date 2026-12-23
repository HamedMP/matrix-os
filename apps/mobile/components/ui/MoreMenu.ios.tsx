import { Button, Host, Image, Menu, Section } from "@expo/ui/swift-ui";
import { accessibilityLabel, contentShape, disabled, frame, shapes } from "@expo/ui/swift-ui/modifiers";
import { useUnistyles } from "react-native-unistyles";

import type { MenuItem, MoreMenuProps } from "./menu-items";

const TARGET = 44;

function rows(items: readonly MenuItem[]) {
  return items.map((item) => (
    <Button
      key={item.key}
      label={item.label}
      systemImage={item.systemImage}
      role={item.destructive ? "destructive" : undefined}
      modifiers={item.disabled ? [disabled(true)] : undefined}
      onPress={item.onSelect}
    />
  ));
}

/** The ··· menu on iOS: the system menu, opened by a tap. A note heads the items it is about. */
export function MoreMenu({ label, items, note }: MoreMenuProps) {
  const { theme } = useUnistyles();

  return (
    <Host matchContents style={{ width: TARGET, height: TARGET }}>
      <Menu
        modifiers={[accessibilityLabel(label)]}
        label={
          <Image
            systemName="ellipsis"
            size={20}
            color={theme.v2.colors.textDefault}
            modifiers={[frame({ width: TARGET, height: TARGET }), contentShape(shapes.rectangle())]}
          />
        }
      >
        {note ? (
          <>
            {rows(items.filter((item) => !item.disabled))}
            <Section title={note}>{rows(items.filter((item) => item.disabled))}</Section>
          </>
        ) : rows(items)}
      </Menu>
    </Host>
  );
}
