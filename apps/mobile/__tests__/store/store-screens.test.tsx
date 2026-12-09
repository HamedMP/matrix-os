import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import type { StoreCard } from "@matrix-os/contracts/mobile";

import { StoreHomeScreen } from "../../components/store/StoreHomeScreen";
import { StoreListingScreen } from "../../components/store/StoreListingScreen";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }) }));

const card = (over: Partial<StoreCard> = {}): StoreCard => ({
  id: "matrix:notes", name: "Notes", tagline: "Write things down", maker: "Made by Matrix", rating: "4.5 · 2 ratings",
  installed: false, needs: ["Gmail"], optional: ["Calendar"], description: "A notes app", highlights: ["Fast"], ...over,
});
const mockHome = jest.fn(async () => ({ featured: card(), sections: [{ id: "topApps", title: "Top apps", state: "ok", items: [card({ id: "matrix:todo", name: "Todo" })] }, { id: "newThisWeek", title: "New this week", state: "error", items: [] }], stale: false }));
const mockSearch = jest.fn(async (_q: string) => [] as StoreCard[]);
const mockListing = jest.fn(async () => card());
const mockInstall = jest.fn(async () => ({ jobId: "j", skippedOptional: ["Calendar"] }));
const mockClient = { computer: () => ({ store: { home: mockHome, search: mockSearch, listing: mockListing, install: mockInstall } }) };
jest.mock("../../lib/client", () => ({ useMobileClient: () => mockClient, FeatureUnsupportedError: class FeatureUnsupportedError extends Error {} }));

function wrap(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>{node}</SafeAreaInsetsContext.Provider>
    </QueryClientProvider>,
  );
}

describe("Store on the phone (M9.1-M9.7)", () => {
  afterEach(cleanup);

  it("shows the home in one column, a failed section as an error, and no price anywhere", async () => {
    wrap(<StoreHomeScreen computerId="alice:primary" computerLabel="Main computer" />);
    expect(await screen.findByTestId("store-row-matrix:todo")).toBeTruthy();
    expect(screen.getByText("This section didn't load.")).toBeTruthy();
    expect(screen.queryByText(/\$\d/)).toBeNull();
    fireEvent.press(screen.getByTestId("store-row-matrix:todo"));
    expect(mockPush).toHaveBeenCalledWith("/store/alice%3Aprimary/matrix%3Atodo");
  });

  it("suggests a rabbit when search finds nothing", async () => {
    wrap(<StoreHomeScreen computerId="alice:primary" computerLabel="Main computer" />);
    fireEvent.changeText(screen.getByTestId("store-search"), "tax helper");
    fireEvent(screen.getByTestId("store-search"), "submitEditing");
    expect(await screen.findByTestId("store-no-results")).toBeTruthy();
    expect(mockSearch).toHaveBeenCalledWith("tax helper");
  });

  it("shows needed vs optional connections and states limited mode after install", async () => {
    wrap(<StoreListingScreen computerId="alice:primary" listingId="matrix:notes" computerLabel="Main computer" />);
    expect(await screen.findByText("Needs Gmail")).toBeTruthy();
    expect(screen.getByText("Works better with Calendar (optional)")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("store-install")); });
    expect(mockInstall).toHaveBeenCalledWith("matrix:notes");
    expect(screen.getByText("Installing on Main computer. It runs without Calendar until you connect them.")).toBeTruthy();
  });
});
