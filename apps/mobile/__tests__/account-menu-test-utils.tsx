// The native account menus, drawn as plain views so a test can read and press
// their items. Use inside a jest.mock factory:
//   jest.mock("@expo/ui/swift-ui", () => require("./account-menu-test-utils").swiftUiMenuMock());
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

/** iOS: the system menu, with each item a pressable row. */
export function swiftUiMenuMock() {
  return {
    Host: ({ children }: { children: ReactNode }) => <View testID="swift-ui-host">{children}</View>,
    Menu: ({ label, children, modifiers }: { label: ReactNode; children: ReactNode; modifiers?: unknown[] }) => (
      <View testID="ios-menu" {...{ menuModifiers: modifiers }}>
        <View testID="ios-menu-label">{label}</View>
        {children}
      </View>
    ),
    Image: ({ systemName }: { systemName: string }) => <View testID={`sf-${systemName}`} />,
    Button: ({ label, role, onPress }: { label: string; role?: string; onPress?: () => void }) => (
      <Pressable accessibilityRole="menuitem" accessibilityLabel={label} onPress={onPress} {...{ menuRole: role }}>
        <Text>{label}</Text>
      </Pressable>
    ),
  };
}

export function swiftUiModifiersMock() {
  return {
    accessibilityLabel: (label: string) => ({ $type: "accessibilityLabel", label }),
    frame: (params: unknown) => ({ $type: "frame", params }),
    contentShape: (shape: unknown) => ({ $type: "contentShape", shape }),
    shapes: { rectangle: () => ({ type: "rectangle" }) },
  };
}

/** Android: Compose's dropdown menu, open only while `expanded`. */
export function composeMenuMock() {
  function DropdownMenu({ expanded, onDismissRequest, children }: { expanded?: boolean; onDismissRequest?: () => void; children: ReactNode }) {
    return (
      <View testID="android-menu" {...{ expanded }}>
        {children}
        {expanded ? <Pressable testID="android-menu-scrim" onPress={onDismissRequest} /> : null}
      </View>
    );
  }
  DropdownMenu.Trigger = ({ children }: { children: ReactNode }) => <View>{children}</View>;
  DropdownMenu.Items = ({ children }: { children: ReactNode }) => <View testID="android-menu-items">{children}</View>;
  function DropdownMenuItem({ onClick, enabled = true, elementColors, children }: { onClick?: () => void; enabled?: boolean; elementColors?: { textColor?: string }; children: ReactNode }) {
    return (
      <Pressable accessibilityRole="menuitem" disabled={!enabled} onPress={onClick} {...{ textColor: elementColors?.textColor }}>
        {children}
      </Pressable>
    );
  }
  DropdownMenuItem.Text = ({ children }: { children: ReactNode }) => <>{children}</>;
  const HorizontalDivider = () => <View testID="android-menu-divider" />;
  return {
    Host: ({ children }: { children: ReactNode }) => <View testID="compose-host">{children}</View>,
    Box: ({ children }: { children?: ReactNode }) => <View>{children}</View>,
    DropdownMenu,
    DropdownMenuItem,
    HorizontalDivider,
    Text: ({ children }: { children: ReactNode }) => <Text>{children}</Text>,
  };
}
