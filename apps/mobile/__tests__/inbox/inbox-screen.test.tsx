import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { MobileFleetSnapshotSchema } from "@matrix-os/contracts/mobile";

import { MApprovalCard } from "../../components/m/ApprovalCard";
import { InboxScreen } from "../../components/inbox/InboxScreen";
import type { InboxItem } from "../../lib/inbox/contract";
import { mergeInbox, type ComputerInboxState } from "../../lib/inbox/model";
import type { InboxState } from "../../lib/inbox/use-inbox";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
// For the Inbox tab route: its permission read and its context (InboxScreen itself is real).
let mockPermission: "granted" | "denied" = "granted";
jest.mock("@/lib/push-permission-timing", () => ({ readPushPermission: async () => mockPermission }));
let mockInbox: unknown = null;
jest.mock("@/lib/inbox/inbox-context", () => ({ useInboxContext: () => ({ inbox: mockInbox, computerCount: 2, viewOf: () => undefined }) }));
// The Invitations section has its own suite (team-sharing-eng767); this one tests the Inbox tab around it.
jest.mock("@/components/team-sharing/InboxInvitations", () => ({ InboxInvitations: () => null }));
jest.mock("@/lib/fleet/use-home-fleet", () => ({ useHomeFleet: () => ({ home: null, snapshot: null }), useHomeMissionActivity: () => ({ home: null, needsYou: [], approvals: [] }), useHomeCapacity: () => ({ capacity: null, reclaim: jest.fn(), approveJob: jest.fn() }) }));

const NOW = Date.now();
const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({
  id, source: "agents", kind: "approval", state: "needs_you", title: id, actor: { name: "ux-pass", harness: "codex" }, createdAt: NOW - 120_000, revision: 1, ...over,
});
const computers = [{ id: "a:primary", label: "Main computer" }, { id: "a:mac", label: "This computer" }];

function inbox(states: Record<string, ComputerInboxState>): InboxState {
  return { merged: mergeInbox(computers, states, NOW), states, loading: false, inventoryFailed: false, refresh: jest.fn(async () => undefined) };
}

function renderInbox(value: InboxState, fleet?: Parameters<typeof InboxScreen>[0]["fleet"], mission?: Parameters<typeof InboxScreen>[0]["mission"]) {
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
      <InboxScreen inbox={value} computerCount={2} viewOf={() => undefined} fleet={fleet} mission={mission} />
    </SafeAreaInsetsContext.Provider>,
  );
}

describe("Inbox (M4.1, M4.3)", () => {
  afterEach(cleanup);

  it("lists needs-you items with the action per kind and opens the item", async () => {
    renderInbox(inbox({
      "a:primary": { kind: "ok", asOf: NOW, items: [item("Approve 3 file changes"), item("Medic asks", { kind: "question", sessionRef: "tws_x:tt_y" })] },
      "a:mac": { kind: "ok", asOf: NOW, items: [item("Race finished", { kind: "race", createdAt: NOW - 600_000 })] },
    }));
    await act(async () => undefined);
    expect(screen.getByText("3 need you · across 2 computers")).toBeTruthy();
    // M4.1: the segment and the section header both read "Needs you · 3".
    expect(screen.getAllByText("Needs you · 3")).toHaveLength(2);
    expect(screen.getByText("Oldest first")).toBeTruthy();
    const actions = screen.getAllByRole("button").filter((b) => String(b.props.testID ?? "").endsWith("-action")).map((b) => b.props.accessibilityLabel ?? b.props.testID);
    expect(actions).toHaveLength(3);
    fireEvent.press(screen.getByTestId("inbox-row-a:primary/Approve 3 file changes-action"));
    expect(mockPush).toHaveBeenCalledWith("/inbox-item/a%3Aprimary/Approve%203%20file%20changes");
  });

  it("opens Pick a winner from a race row (M4.7)", async () => {
    const raceId = "33333333-3333-4333-8333-333333333333";
    renderInbox(inbox({
      "a:primary": { kind: "ok", asOf: NOW, items: [item("Race finished", { kind: "race_finished", raceId })] },
      "a:mac": { kind: "ok", asOf: NOW, items: [] },
    }));
    await act(async () => undefined);
    fireEvent.press(screen.getByTestId("inbox-row-a:primary/Race finished-action"));
    expect(mockPush).toHaveBeenLastCalledWith(`/race/a%3Aprimary/${raceId}`);
  });

  it("switches between Needs you, Activity and Done like M4.1 (Figma 3219:4018)", async () => {
    renderInbox(inbox({
      "a:primary": { kind: "ok", asOf: NOW, items: [item("Approve 3 file changes"), item("e2e finished", { kind: "info", state: "done", createdAt: NOW - 60_000 })] },
      "a:mac": { kind: "ok", asOf: NOW, items: [] },
    }));
    await act(async () => undefined);
    const segments = screen.getAllByRole("radio").filter((radio) => String(radio.props.testID ?? "").startsWith("inbox-segment-")).map((radio) => radio.props.accessibilityLabel);
    expect(segments).toEqual(["Needs you · 1", "Activity", "Done"]);
    expect(screen.getByText("Earlier today")).toBeTruthy();
    fireEvent.press(screen.getByRole("radio", { name: "Done" }));
    expect(screen.queryByText("Approve 3 file changes")).toBeNull();
    expect(screen.getByText("e2e finished")).toBeTruthy();
    fireEvent.press(screen.getByRole("radio", { name: "Activity" }));
    expect(screen.getByText("Approve 3 file changes")).toBeTruthy();
  });

  it("puts the fleet strip on top of Needs you and opens Fleet from it (M17.0, M17.1)", async () => {
    const snapshot = MobileFleetSnapshotSchema.parse({
      computers: [{ computerId: "a:primary", name: "Main computer", state: "ok", cpuPct: 31, ramPct: 44, lastSeenAt: null, queuedCount: 0, saturatedSince: null }],
      accounts: [{ accountId: "acc_claude", harness: "claude", label: "Claude", level: "critical", fiveHourPct: 92, weeklyPct: null, resetsAt: null, weeklyResetsAt: null, agentCount: 3, runOutEstimate: null, observedAt: new Date(NOW).toISOString(), stale: false }],
      creditMinor: null, creditLimitMinor: null, agents: [], limits: [], warning: true, observedAt: new Date(NOW).toISOString(),
    });
    const onOpen = jest.fn();
    renderInbox(inbox({ "a:primary": { kind: "ok", asOf: NOW, items: [] }, "a:mac": { kind: "ok", asOf: NOW, items: [] } }), { snapshot, onOpen });
    await act(async () => undefined);
    expect(screen.getByText("Main 31%")).toBeTruthy();
    expect(screen.getByText("92%")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Fleet: 1 computer · 1 account" }));
    expect(onOpen).toHaveBeenCalled();
    fireEvent.press(screen.getByRole("radio", { name: "Activity" }));
    expect(screen.queryByText("Main 31%")).toBeNull();
  });

  it("adds mission-control rows after the inbox's own and filters by kind (M17.1)", async () => {
    const ny = (kind: "out_of_usage" | "auth" | "stalled", title: string) => ({ id: `ny_${kind}`, kind, nodeId: "n", agentLabel: "ws9-d2-runs", harness: "claude", computerName: "Main computer", title, detail: "Paused · work saved", actionTarget: null, at: new Date(NOW - 60_000).toISOString() });
    const onMove = jest.fn();
    const onSignIn = jest.fn();
    renderInbox(inbox({ "a:primary": { kind: "ok", asOf: NOW, items: [item("Approve 3 file changes")] }, "a:mac": { kind: "ok", asOf: NOW, items: [] } }), undefined, {
      items: [ny("out_of_usage", "Claude Max is out until 14:10"), ny("auth", "Codex is signed out"), ny("stalled", "No progress for 42 minutes")],
      onMove, onSignIn, onOpenPage: jest.fn(),
    });
    await act(async () => undefined);
    expect(screen.getAllByText("Needs you · 4").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ws9-d2-runs · claude · Main")).toHaveLength(3);
    fireEvent.press(screen.getByTestId("mission-row-ny_auth-action"));
    expect(onSignIn).toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("mission-row-ny_out_of_usage-action"));
    expect(onMove).toHaveBeenCalled();
    expect(screen.queryByTestId("mission-row-ny_stalled-action")).toBeNull();
    const filters = screen.getAllByRole("radio").filter((r) => String(r.props.testID ?? "").startsWith("needs-you-filter-"));
    expect(filters.map((r) => r.props.accessibilityLabel)).toEqual(["All 4", "Permissions", "Usage", "Sign-in", "Stalled"]);
    fireEvent.press(screen.getByTestId("needs-you-filter-usage"));
    expect(screen.queryByText("Approve 3 file changes")).toBeNull();
    expect(screen.getByText("Claude Max is out until 14:10")).toBeTruthy();
  });

  it("says All caught up only when every computer answered", async () => {
    renderInbox(inbox({ "a:primary": { kind: "ok", asOf: NOW, items: [] }, "a:mac": { kind: "ok", asOf: NOW, items: [] } }));
    await act(async () => undefined);
    expect(screen.getByTestId("inbox-caught-up")).toBeTruthy();
    cleanup();
    renderInbox(inbox({ "a:primary": { kind: "ok", asOf: NOW, items: [] }, "a:mac": { kind: "error" } }));
    await act(async () => undefined);
    expect(screen.queryByTestId("inbox-caught-up")).toBeNull();
    expect(screen.getByText("1 computer unreachable: can't confirm")).toBeTruthy();
  });

  it("names a computer whose Matrix has no agents inbox yet", async () => {
    renderInbox(inbox({ "a:primary": { kind: "ok", asOf: NOW, items: [] }, "a:mac": { kind: "unsupported" } }));
    await act(async () => undefined);
    expect(screen.getByTestId("inbox-unsupported")).toBeTruthy();
    expect(screen.queryByTestId("inbox-caught-up")).toBeNull();
  });
});

describe("M/Approval card (M4.4–M4.6)", () => {
  afterEach(cleanup);
  const approval = { approvalId: "a", revision: 1, actionDigest: "d".repeat(64), sessionGeneration: "2", actionSummary: "Edit 3 files", options: ["allow_once" as const, "deny" as const], expiresAt: NOW + 90_000 };

  it("shows the binding line and Deny/Approve", () => {
    const onDecide = jest.fn();
    render(<MApprovalCard title="t" who="w" approval={approval} now={NOW} offline={false} busy={false} onDecide={onDecide} onOpen={jest.fn()} />);
    expect(screen.getByTestId("approval-binding").props.children).toContain("gen 2 · dddddddd · expires in 1:30");
    fireEvent.press(screen.getByTestId("approval-approve"));
    expect(onDecide).toHaveBeenCalledWith("allow_once");
  });

  it("past the hold shows only Open (APR-4)", () => {
    render(<MApprovalCard title="t" who="w" approval={{ ...approval, expiresAt: NOW - 1 }} now={NOW} offline={false} busy={false} onDecide={jest.fn()} onOpen={jest.fn()} />);
    expect(screen.queryByTestId("approval-approve")).toBeNull();
    expect(screen.getByTestId("approval-open")).toBeTruthy();
  });

  it("offline disables the decision and queues nothing", () => {
    render(<MApprovalCard title="t" who="w" approval={approval} now={NOW} offline busy={false} onDecide={jest.fn()} onOpen={jest.fn()} />);
    expect(screen.queryByTestId("approval-approve")).toBeNull();
    expect(screen.getByText("Reconnect to approve")).toBeTruthy();
  });
});

describe("Inbox notification row (Greptile #4134)", () => {
  it("re-reads permission when the app comes back to the foreground", async () => {
    const { AppState } = require("react-native");
    const listeners: ((state: string) => void)[] = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type: unknown, listener: unknown) => {
      listeners.push(listener as (state: string) => void);
      return { remove: jest.fn() };
    });
    mockPermission = "denied";
    mockInbox = inbox({ "a:primary": { kind: "ok", asOf: NOW, items: [] }, "a:mac": { kind: "ok", asOf: NOW, items: [] } });
    const InboxTab = require("../../app/(studio)/(tabs)/inbox").default;
    render(
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        <InboxTab />
      </SafeAreaInsetsContext.Provider>,
    );
    await act(async () => undefined);
    expect(screen.getByTestId("inbox-push-blocked")).toBeTruthy();
    mockPermission = "granted";
    await act(async () => { listeners.forEach((listener) => listener("active")); });
    expect(screen.queryByTestId("inbox-push-blocked")).toBeNull();
  });
});

function InboxRowUnderTest() {
  const { MInboxRow } = jest.requireActual("../../components/m/InboxRow");
  return <MInboxRow title="curl https://x" detail="codex · Main" age="1m" state="needs_you" actionLabel="Review" onAction={jest.fn()} onPress={jest.fn()} testID="row" />;
}

describe("private request text stays out of session replay (Codex run 3 P0)", () => {
  it("wraps the approval card's request and each row's title in the replay mask", () => {
    const { AnalyticsMask } = jest.requireActual("../../lib/analytics");
    const { within } = jest.requireActual("@testing-library/react-native");
    const approval = { approvalId: "a", revision: 1, actionDigest: "d".repeat(64), sessionGeneration: "2", actionSummary: "rm -rf /tmp/x", options: ["allow_once" as const, "deny" as const], expiresAt: NOW + 90_000 };
    render(<MApprovalCard title="Run a command" who="codex" approval={approval} now={NOW} offline={false} busy={false} onDecide={jest.fn()} onOpen={jest.fn()} />);
    const masks = screen.UNSAFE_getAllByType(AnalyticsMask);
    expect(masks.some((mask: unknown) => within(mask as never).queryByText("rm -rf /tmp/x") !== null)).toBe(true);
    cleanup();
    render(<InboxRowUnderTest />);
    const rowMasks = screen.UNSAFE_getAllByType(AnalyticsMask);
    expect(rowMasks.some((mask: unknown) => within(mask as never).queryByText("curl https://x") !== null)).toBe(true);
  });
});
