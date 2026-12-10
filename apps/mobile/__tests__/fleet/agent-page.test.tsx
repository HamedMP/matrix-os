import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { MobileAgentPageSchema, MobileMentionTargetSchema } from "@matrix-os/contracts/mobile";

import { AgentPageScreen } from "../../components/fleet/AgentPageScreen";

jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));

const ref = (lineageId: string, label: string, harness: string | null = "codex") => ({ lineageId, label, harness });
const base = (id: string) => ({ id, position: id, revision: 1, createdAt: "2026-12-09T12:00:00.000Z" });
const PAGE = MobileAgentPageSchema.parse({
  agent: ref("lin_broker", "ws9-d1-broker"), computerName: "build-server", location: null, parent: ref("lin_coord", "coordinator", "claude"),
  breadcrumbs: [ref("lin_coord", "coordinator", "claude")],
  blocks: [
    { ...base("b-1"), kind: "message", author: "envelope", from: ref("lin_coord", "coordinator", "claude"), relation: "parent", headline: "brief", text: "Build D1." },
    { ...base("b-3"), kind: "child_agent", child: ref("lin_fix", "d1-fixtures"), state: "working", computerName: "build-server", summary: "214 fixtures" },
  ],
  nextCursor: null, catchingUp: false,
});
const TARGET = MobileMentionTargetSchema.parse({ kind: "agent", lineageId: "lin_d2", blockId: null, label: "ws9-d2-runs", detail: "claude · needs you", archived: false });

function renderPage(props: Partial<Parameters<typeof AgentPageScreen>[0]> = {}) {
  const callbacks = { onOpenAgent: jest.fn(), onSend: jest.fn(async () => undefined), onMentionQuery: jest.fn() };
  render(
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
      <AgentPageScreen page={PAGE} error={null} mentions={[]} {...callbacks} {...props} />
    </SafeAreaInsetsContext.Provider>,
  );
  return callbacks;
}

describe("Native agent page (M17.6 3339:224371, M17.7 3339:224539)", () => {
  afterEach(cleanup);

  it("shows the brief and child cards and opens a child's page", () => {
    const { onOpenAgent } = renderPage();
    expect(screen.getByText("ws9-d1-broker")).toBeTruthy();
    expect(screen.getByText("From coordinator · brief")).toBeTruthy();
    expect(screen.getByText("coordinator › ws9-d1-broker")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Open d1-fixtures" }));
    expect(onOpenAgent).toHaveBeenCalledWith("lin_fix");
  });

  it("asks for mentions after @, inserts the pick and sends with its ref", async () => {
    const callbacks = renderPage({ mentions: [TARGET] });
    fireEvent.changeText(screen.getByLabelText("Message ws9-d1-broker"), "Compare with @ws9");
    expect(callbacks.onMentionQuery).toHaveBeenLastCalledWith("ws9");
    expect(screen.getByText("Up to 8 KB · owner only")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Mention ws9-d2-runs" }));
    expect(screen.getByLabelText("Message ws9-d1-broker").props.value).toBe("Compare with @ws9-d2-runs ");
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Send" })); });
    expect(callbacks.onSend).toHaveBeenCalledWith("Compare with @ws9-d2-runs", [TARGET]);
  });
});
