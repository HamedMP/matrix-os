import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { MTabBar } from "../../components/m/TabBar";

function renderBar(props: Partial<React.ComponentProps<typeof MTabBar>> = {}) {
  const onTabPress = jest.fn();
  render(
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
      <MTabBar activeRoute="studio" onTabPress={onTabPress} {...props} />
    </SafeAreaInsetsContext.Provider>,
  );
  return onTabPress;
}

describe("M/Tab bar", () => {
  afterEach(cleanup);

  it("shows Studio, Inbox, Rabbits, Brain and More in that order", () => {
    renderBar();
    expect(screen.getAllByRole("tab").map((tab) => tab.props.accessibilityLabel)).toEqual([
      "Studio", "Inbox", "Rabbits", "Brain", "More",
    ]);
    expect(screen.getAllByRole("tab")[0]!.props.accessibilityState).toEqual({ selected: true });
  });

  it("badges Inbox with the needs-you count, capped at 99+", () => {
    renderBar({ inboxBadgeCount: 2 });
    expect(screen.getByTestId("m-tab-badge-inbox")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    cleanup();
    renderBar({ inboxBadgeCount: 250 });
    expect(screen.getByText("99+")).toBeTruthy();
    expect(screen.getAllByRole("tab")[1]!.props.accessibilityLabel).toBe("Inbox, 99+ need you");
    cleanup();
    renderBar({ inboxBadgeCount: 0 });
    expect(screen.queryByTestId("m-tab-badge-inbox")).toBeNull();
  });

  it("reports a press on the active tab so its stack pops to the root", () => {
    const onTabPress = renderBar({ activeRoute: "inbox" });
    fireEvent.press(screen.getAllByRole("tab")[1]!);
    expect(onTabPress).toHaveBeenLastCalledWith("inbox", true);
    fireEvent.press(screen.getAllByRole("tab")[0]!);
    expect(onTabPress).toHaveBeenLastCalledWith("studio", false);
  });
});
