import { act, fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("@/lib/fleet/use-home-fleet", () => ({ useHomeMissionActivity: () => ({ home: null, needsYou: [], approvals: [] }) }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ computer: "a:primary", item: "inb_1" }), useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
const item = {
  id: "inb_1", source: "agents", kind: "approval", state: "needs_you", title: "Approve 3 file changes", actor: { name: "ux-pass" },
  createdAt: 0, revision: 1, computerId: "a:primary", computerLabel: "Main computer",
};
const mockUndo = jest.fn(async () => "failed" as const);
jest.mock("../../lib/inbox/inbox-context", () => ({
  useInboxContext: () => ({
    inbox: { merged: { needsYou: [item], earlier: [] }, states: { "a:primary": { kind: "ok" } }, refresh: jest.fn() },
    decide: jest.fn(),
    undo: mockUndo,
    viewOf: () => ({ phase: "applied", option: "allow_once", decisionId: "dec_0001", revision: 2, undo: "available" }),
    decidedItem: () => undefined,
    isOffline: () => false,
  }),
}));

import InboxItemRoute from "../../app/(studio)/inbox-item/[computer]/[item]";

describe("Undo that fails (Greptile #4133)", () => {
  it("says the answer still stands and keeps Undo for another try", async () => {
    render(<InboxItemRoute />);
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Undo" })); });
    expect(screen.getByText("Couldn't undo. Your answer still stands; try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });
});
