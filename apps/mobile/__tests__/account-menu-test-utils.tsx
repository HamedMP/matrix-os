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
