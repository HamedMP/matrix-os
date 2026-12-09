import { render, screen } from "@testing-library/react-native";

import { inboxQueryKey } from "../../lib/inbox/use-inbox";

jest.mock("@/lib/fleet/use-home-fleet", () => ({ useHomeMissionActivity: () => ({ home: null, needsYou: [], approvals: [] }) }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ computer: "a:primary", item: "inb_1" }), useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
let mockState: { kind: string } = { kind: "loading" };
let mockNeedsYou: unknown[] = [];
jest.mock("../../lib/inbox/inbox-context", () => ({
  useInboxContext: () => ({
    inbox: { merged: { needsYou: mockNeedsYou, earlier: [] }, states: { "a:primary": mockState }, refresh: jest.fn() },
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

describe("a question that was an approval keeps its text out of session replay (Codex run 4 P0)", () => {
  afterEach(() => { mockNeedsYou = []; });

  it("masks the title, the carried-over request and who asked", () => {
    const { AnalyticsMask } = jest.requireActual("../../lib/analytics");
    const { within } = jest.requireActual("@testing-library/react-native");
    mockState = { kind: "ok" };
    mockNeedsYou = [{
      id: "inb_1", source: "approval", kind: "question", state: "needs_you", title: "Answer in the pane",
      preview: "rm -rf /tmp/private", actor: { name: "fix-ci", harness: "codex" }, createdAt: 0, revision: 2,
      computerId: "a:primary", computerLabel: "Main computer",
    }];
    render(<InboxItemRoute />);
    const masks = screen.UNSAFE_getAllByType(AnalyticsMask);
    for (const text of ["Answer in the pane", "rm -rf /tmp/private", "fix-ci · codex · Main computer"]) {
      expect(masks.some((mask: unknown) => within(mask as never).queryByText(text) !== null)).toBe(true);
    }
  });
});
