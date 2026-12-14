import { render, screen } from "@testing-library/react-native";

import { inboxQueryKey } from "../../lib/inbox/use-inbox";

jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ computer: "a:primary", item: "inb_1" }), useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
let mockState: { kind: string } = { kind: "loading" };
jest.mock("../../lib/inbox/inbox-context", () => ({
  useInboxContext: () => ({
    inbox: { merged: { needsYou: [], earlier: [] }, states: { "a:primary": mockState }, refresh: jest.fn() },
    decide: jest.fn(), undo: jest.fn(), viewOf: () => undefined, decidedItem: () => undefined, isOffline: () => false,
  }),
}));

import InboxItemRoute from "../../app/(studio)/inbox-item/[computer]/[item]";

describe("an inbox item before its computer answered (Greptile #4132)", () => {
  it("waits while the inbox loads instead of calling the item answered", () => {
    mockState = { kind: "loading" };
    render(<InboxItemRoute />);
    expect(screen.getByTestId("inbox-item-checking")).toBeTruthy();
    expect(screen.queryByTestId("inbox-item-gone")).toBeNull();
  });

  it("says it cannot check when the computer's inbox failed", () => {
    mockState = { kind: "error" };
    render(<InboxItemRoute />);
    expect(screen.getByTestId("inbox-item-unreachable")).toBeTruthy();
    expect(screen.queryByTestId("inbox-item-gone")).toBeNull();
  });

  it("calls it gone only when the computer answered without it", () => {
    mockState = { kind: "ok" };
    render(<InboxItemRoute />);
    expect(screen.getByTestId("inbox-item-gone")).toBeTruthy();
  });
});

describe("inbox cache key (Greptile #4132)", () => {
  it("differs between two self-hosted gateways", () => {
    expect(inboxQueryKey("self-hosted", { id: "self:primary", baseUrl: "https://a.example" }))
      .not.toEqual(inboxQueryKey("self-hosted", { id: "self:primary", baseUrl: "https://b.example" }));
  });
});
