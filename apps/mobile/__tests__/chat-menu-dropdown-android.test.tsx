import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Alert, Pressable, Text } from "react-native";

import { ChatContextMenu } from "../components/ChatContextMenu";
import type { ChatManageMenu, ItemMenuAction } from "../components/chat-menu-actions";

// Jest resolves the iOS files; this suite draws the menu Android draws.
jest.mock("../components/ChatMenuTrigger", () => jest.requireActual("../components/ChatMenuTrigger.tsx"));
jest.mock("@expo/ui/jetpack-compose", () => require("./account-menu-test-utils").composeMenuMock());

const NOTE = "Stop the chat first.";
const item = (key: string, more: Partial<ItemMenuAction> = {}): ItemMenuAction =>
  ({ id: "item", key, label: key, systemImage: "pin", onSelect: jest.fn(), ...more });

function openMenu(manage: ChatManageMenu) {
  render(<ChatContextMenu chatId="chat_1" manage={manage}><Pressable testID="row"><Text>Row</Text></Pressable></ChatContextMenu>);
  expect(screen.queryByTestId("android-menu")).toBeNull();
  fireEvent(screen.getByTestId("row"), "longPress");
  return within(screen.getByTestId("android-menu-items"));
}

const isOpen = () => screen.getByTestId("android-menu").props.expanded as boolean;

it("opens a dropdown under the row, as an alert has no room for these actions", () => {
  const alert = jest.spyOn(Alert, "alert");
  const menu = openMenu({ actions: [item("Pin"), item("Rename"), item("Archive"), item("Delete", { destructive: true })] });

  const rows = menu.getAllByRole("menuitem");
  expect(rows.map((row) => within(row).getByText(/.+/).props.children)).toEqual(["Pin", "Rename", "Archive", "Copy chat ID", "Delete"]);
  expect(rows[4]?.props.textColor).toBe("#BA5236");
  expect(isOpen()).toBe(true);
  expect(alert).not.toHaveBeenCalled();
});

it("closes and does what was chosen", () => {
  const rename = item("Rename");
  const menu = openMenu({ actions: [item("Pin"), rename, item("Archive")] });
  fireEvent.press(menu.getByText("Rename"));

  expect(rename.onSelect).toHaveBeenCalledTimes(1);
  expect(isOpen()).toBe(false);
});

it("closes on a tap outside without doing anything", () => {
  const actions = [item("Pin"), item("Rename"), item("Archive")];
  openMenu({ actions });
  fireEvent.press(screen.getByTestId("android-menu-scrim"));

  expect(isOpen()).toBe(false);
  for (const { onSelect } of actions) expect(onSelect).not.toHaveBeenCalled();
});

it("shows what cannot be chosen now, with the reason under it", () => {
  const archive = item("Archive", { disabled: true });
  const menu = openMenu({ actions: [item("Pin"), item("Rename"), archive], note: NOTE });
  fireEvent.press(menu.getByText("Archive"));

  expect(archive.onSelect).not.toHaveBeenCalled();
  expect(menu.getByText(NOTE)).toBeTruthy();
});

it("lets TalkBack do the same from the row", () => {
  const pin = item("Pin");
  render(<ChatContextMenu chatId="chat_1" manage={{ actions: [pin, item("Rename"), item("Archive")] }}><Pressable testID="row" /></ChatContextMenu>);
  act(() => { screen.getByTestId("row").props.onAccessibilityAction({ nativeEvent: { actionName: "Pin" } }); });

  expect(pin.onSelect).toHaveBeenCalledTimes(1);
});
