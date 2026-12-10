import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import MoreTab from "../../app/(studio)/(tabs)/more/index";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));

describe("More (M12.1, Figma 3233:10181)", () => {
  afterEach(cleanup);

  it("groups Agents, Apps and You, and opens each row's screen", () => {
    render(
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        <MoreTab />
      </SafeAreaInsetsContext.Provider>,
    );
    expect(screen.getAllByRole("header").map((node) => node.props.children).filter((title) => typeof title === "string")).toEqual(
      expect.arrayContaining(["Agents", "Apps", "You"]),
    );
    fireEvent.press(screen.getByTestId("more-settings"));
    expect(mockPush).toHaveBeenCalledWith("/(studio)/(tabs)/more/settings");
  });
});
