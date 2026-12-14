import { cleanup, fireEvent, render, screen, within } from "@testing-library/react-native";
import type { ReactNode } from "react";

// iOS: the system menu. Its items are drawn as pressable rows so a test can read and press them.
jest.mock("@expo/ui/swift-ui", () => {
  const { Pressable, Text, View } = jest.requireActual<typeof import("react-native")>("react-native");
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
});
jest.mock("@expo/ui/swift-ui/modifiers", () => ({
  accessibilityLabel: (label: string) => ({ $type: "accessibilityLabel", label }),
  frame: (params: unknown) => ({ $type: "frame", params }),
  contentShape: (shape: unknown) => ({ $type: "contentShape", shape }),
  shapes: { rectangle: () => ({ type: "rectangle" }) },
}));

// Android: Compose's dropdown menu, open only while `expanded`.
jest.mock("@expo/ui/jetpack-compose", () => {
  const { Pressable, Text, View } = jest.requireActual<typeof import("react-native")>("react-native");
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
  function DropdownMenuItem({ onClick, elementColors, children }: { onClick?: () => void; elementColors?: { textColor?: string }; children: ReactNode }) {
    return (
      <Pressable accessibilityRole="menuitem" onPress={onClick} {...{ textColor: elementColors?.textColor }}>
        {children}
      </Pressable>
    );
  }
  DropdownMenuItem.Text = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    Host: ({ children }: { children: ReactNode }) => <View testID="compose-host">{children}</View>,
    Box: ({ children }: { children?: ReactNode }) => <View>{children}</View>,
    DropdownMenu,
    DropdownMenuItem,
    Text: ({ children }: { children: ReactNode }) => <Text>{children}</Text>,
  };
});

// Jest resolves the iOS file first, as on an iPhone; the Android one is the plain .tsx file.
import { AccountMenu as IosAccountMenu } from "../components/auth/AccountMenu";
const { AccountMenu: AndroidAccountMenu } = jest.requireActual<typeof import("../components/auth/AccountMenu")>(
  "../components/auth/AccountMenu.tsx",
);

function callbacks() {
  return { onContactSupport: jest.fn(), onSignOut: jest.fn(), onDeleteAccount: jest.fn() };
}

const itemLabels = (root: ReturnType<typeof screen.getByTestId>) =>
  within(root).queryAllByRole("menuitem").map((item) => item.props.accessibilityLabel ?? within(item).getByText(/.+/).props.children);

describe("AccountMenu on iOS", () => {
  afterEach(cleanup);

  it("opens the system menu from an ellipsis named for screen readers", () => {
    render(<IosAccountMenu {...callbacks()} />);

    expect(within(screen.getByTestId("ios-menu-label")).getByTestId("sf-ellipsis")).toBeTruthy();
    expect(screen.getByTestId("ios-menu").props.menuModifiers).toEqual(
      expect.arrayContaining([{ $type: "accessibilityLabel", label: "Account options" }]),
    );
  });

  it("lists Contact support, Sign out and Delete account, with Delete account destructive", () => {
    render(<IosAccountMenu {...callbacks()} />);

    expect(itemLabels(screen.getByTestId("ios-menu"))).toEqual(["Contact support", "Sign out", "Delete account"]);
    expect(screen.getByLabelText("Delete account").props.menuRole).toBe("destructive");
    expect(screen.getByLabelText("Sign out").props.menuRole).toBeUndefined();
  });

  it("calls the matching action for each item", () => {
    const actions = callbacks();
    render(<IosAccountMenu {...actions} />);

    fireEvent.press(screen.getByLabelText("Contact support"));
    fireEvent.press(screen.getByLabelText("Sign out"));
    fireEvent.press(screen.getByLabelText("Delete account"));
    expect(actions.onContactSupport).toHaveBeenCalledTimes(1);
    expect(actions.onSignOut).toHaveBeenCalledTimes(1);
    expect(actions.onDeleteAccount).toHaveBeenCalledTimes(1);
  });
});

describe("AccountMenu on Android", () => {
  afterEach(cleanup);

  it("opens from a 44pt ellipsis button and closes when dismissed", () => {
    render(<AndroidAccountMenu {...callbacks()} />);

    expect(screen.getByTestId("android-menu").props.expanded).toBe(false);
    fireEvent.press(screen.getByLabelText("Account options"));
    expect(screen.getByTestId("android-menu").props.expanded).toBe(true);

    fireEvent.press(screen.getByTestId("android-menu-scrim"));
    expect(screen.getByTestId("android-menu").props.expanded).toBe(false);
  });

  it("lists the same three items, Delete account in the danger colour", () => {
    render(<AndroidAccountMenu {...callbacks()} />);
    fireEvent.press(screen.getByLabelText("Account options"));

    const items = within(screen.getByTestId("android-menu-items")).getAllByRole("menuitem");
    expect(items.map((item) => within(item).getByText(/.+/).props.children)).toEqual([
      "Contact support",
      "Sign out",
      "Delete account",
    ]);
    expect(items[2]?.props.textColor).toBe("#BA5236");
    expect(items[0]?.props.textColor).toBe("#242323");
  });

  it("closes the menu and calls the matching action when an item is chosen", () => {
    const actions = callbacks();
    render(<AndroidAccountMenu {...actions} />);

    fireEvent.press(screen.getByLabelText("Account options"));
    fireEvent.press(screen.getByText("Sign out"));
    expect(actions.onSignOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("android-menu").props.expanded).toBe(false);
  });
});
