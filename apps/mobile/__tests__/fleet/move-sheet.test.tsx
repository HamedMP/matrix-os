jest.mock("../../components/ui/Sheet", () => {
  const { View } = require("react-native");
  return { Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? <View>{children}</View> : null) };
});
import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { MobileMoveOptionsSchema } from "@matrix-os/contracts/mobile";

import { MoveSheet } from "../../components/fleet/MoveSheet";

const OPTIONS = MobileMoveOptionsSchema.parse({
  agentLabel: "ws9-d2-runs",
  current: { harness: "claude", label: "Claude · Max", level: "out", detail: "Out until 14:10" },
  options: [
    { target: { harness: "codex", accountId: "acc_codex" }, label: "Codex · Pro", computerName: "Main", usageLeftPct: 82, recommended: true, detail: "18% used · recommended", disabledReason: null },
    { target: { harness: "opencode", accountId: "acc_matrix" }, label: "OpenCode · Matrix AI credit", computerName: "Main", usageLeftPct: null, recommended: false, detail: "$4.20 left", disabledReason: null },
    { target: { harness: "antigravity", accountId: "acc_ag" }, label: "Antigravity · Gemini", computerName: "Main", usageLeftPct: 4, recommended: false, detail: "96% of today used", disabledReason: "Almost out" },
  ],
  carries: [{ kind: "worktree", text: "Worktree" }, { kind: "brief", text: "Brief" }],
});

describe("Native Move to another harness (M17.3, Figma 3327:219780)", () => {
  afterEach(cleanup);

  it("preselects the recommended target, dims exhausted ones and moves to the chosen one", () => {
    const onConfirm = jest.fn();
    render(<MoveSheet visible options={OPTIONS} error={null} busy={false} failed={false} onClose={jest.fn()} onConfirm={onConfirm} />);
    expect(screen.getByText("Move ws9-d2-runs")).toBeTruthy();
    expect(screen.getByText("Out until 14:10 · keeps worktree & brief.")).toBeTruthy();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => [r.props.accessibilityState.checked, r.props.accessibilityState.disabled])).toEqual([[true, false], [false, false], [false, true]]);
    fireEvent.press(radios[1]!);
    fireEvent.press(screen.getByRole("button", { name: "Move to OpenCode" }));
    expect(onConfirm).toHaveBeenCalledWith(OPTIONS.options[1]);
  });

  it("says when the move failed and keeps the choice", () => {
    render(<MoveSheet visible options={OPTIONS} error={null} busy={false} failed onClose={jest.fn()} onConfirm={jest.fn()} />);
    expect(screen.getByText("Couldn't move it. Try again.")).toBeTruthy();
  });
});
