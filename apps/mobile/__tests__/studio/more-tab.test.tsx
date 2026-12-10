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
    expect(screen.getAllByRole("header").map((node) => node.props.children).filter((title) => typeof title === "string")).toEqual(
      expect.arrayContaining(["Apps", "You"]),
    );
    expect(screen.getByTestId("more-shared")).toBeTruthy();
    expect(screen.queryByTestId("more-chats")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Open Team" }));
    expect(mockPush).toHaveBeenLastCalledWith("/(studio)/shared");
    fireEvent.press(screen.getByRole("button", { name: "Open My apps" }));
    expect(mockPush).toHaveBeenLastCalledWith("/apps");
    fireEvent.press(screen.getByTestId("more-settings"));
    expect(mockPush).toHaveBeenCalledWith("/(studio)/(tabs)/more/settings");
  });
});
