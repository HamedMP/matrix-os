import { Button, Host, Image, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel, contentShape, frame, shapes } from "@expo/ui/swift-ui/modifiers";
import { useUnistyles } from "react-native-unistyles";

import { ACCOUNT_MENU_LABEL, accountMenuItems, type AccountMenuProps } from "./account-menu-actions";

const TARGET = 44;

/** The ··· account menu on iOS: the system menu, opened by a tap. */
export function AccountMenu(props: AccountMenuProps) {
  const { theme } = useUnistyles();

  return (
    <Host matchContents style={{ width: TARGET, height: TARGET }}>
      <Menu
        modifiers={[accessibilityLabel(ACCOUNT_MENU_LABEL)]}
        label={
          <Image
            systemName="ellipsis"
            size={20}
            color={theme.v2.colors.textDefault}
            modifiers={[frame({ width: TARGET, height: TARGET }), contentShape(shapes.rectangle())]}
          />
        }
      >
        {accountMenuItems(props).map((item) => (
          <Button
            key={item.key}
            label={item.label}
            role={item.destructive ? "destructive" : undefined}
            onPress={item.onSelect}
          />
        ))}
      </Menu>
    </Host>
  );
}
