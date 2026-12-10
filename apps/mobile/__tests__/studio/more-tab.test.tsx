import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import MoreTab from "../../app/(studio)/(tabs)/more/index";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));

describe("More (M12.1, Figma 3233:10181)", () => {
  afterEach(cleanup);

  it("groups an untitled Agents group, then Apps and You, and opens each row's screen", () => {
    render(
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        <MoreTab />
      </SafeAreaInsetsContext.Provider>,
    );
    expect(screen.getAllByRole("header").map((node) => node.props.children)).toEqual(["More", "Apps", "You"]);
    const destinations = [
      ["Agents", "/agents"],
      ["Schedules", "/agents/schedules"],
      ["Team", "/(studio)/shared"],
      ["Browser runs", "/browser-runs"],
      ["Matrix Store", "/store"],
      ["Files", "/files"],
      ["My apps", "/apps"],
      ["Chats", "/(drawer)"],
      ["Settings", "/(studio)/(tabs)/more/settings"],
    ];
    const rows = screen.getAllByRole("button");
    expect(rows.map((node) => node.props.accessibilityLabel)).toEqual(destinations.map(([label]) => `Open ${label}`));
    for (const [label, href] of destinations) {
      fireEvent.press(screen.getByRole("button", { name: `Open ${label}` }));
      expect(mockPush).toHaveBeenLastCalledWith(href);
    }
  });
});
