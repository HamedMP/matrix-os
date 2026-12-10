jest.mock("../../components/ui/Sheet", () => {
  const { View } = require("react-native");
  return { Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? <View>{children}</View> : null) };
});
const mockAuthenticate = jest.fn();
jest.mock("expo-local-authentication", () => ({ authenticateAsync: (options: unknown) => mockAuthenticate(options) }));
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { MobilePendingPermissionSchema } from "@matrix-os/contracts/mobile";

import { AlwaysAllowSheet } from "../../components/fleet/AlwaysAllowSheet";

const pending = MobilePendingPermissionSchema.parse({
  approvalId: "apr_1", agentLabel: "ux-pass", harness: "antigravity", computerName: "Main", projectLabel: "matrix-os",
  command: "pnpm vitest run tests/ui", commandKind: "run_tests", hardDeny: null, detail: "", suggestedPrefix: [], ruleCapReached: false,
});

describe("Native Always allow (M17.4, Figma 3327:219876)", () => {
  beforeEach(() => mockAuthenticate.mockReset().mockResolvedValue({ success: true }));
  afterEach(cleanup);

  it("asks for Face ID, then makes the rule for the chosen scope", async () => {
    const onAllow = jest.fn(async () => undefined);
    render(<AlwaysAllowSheet visible pending={pending} onClose={jest.fn()} onAllow={onAllow} />);
    expect(screen.getByText('Always allow "Run tests"')).toBeTruthy();
    fireEvent.press(screen.getByRole("radio", { name: "All agents in matrix-os, Project rule" }));
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Allow with Face ID" })); });
    expect(mockAuthenticate).toHaveBeenCalledWith(expect.objectContaining({ promptMessage: 'Always allow "Run tests"' }));
    expect(onAllow).toHaveBeenCalledWith("project");
  });

  it("makes no rule when Face ID is cancelled", async () => {
    mockAuthenticate.mockResolvedValue({ success: false });
    const onAllow = jest.fn(async () => undefined);
    render(<AlwaysAllowSheet visible pending={pending} onClose={jest.fn()} onAllow={onAllow} />);
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Allow with Face ID" })); });
    expect(onAllow).not.toHaveBeenCalled();
    expect(screen.getByText("Allowing needs Face ID or your passcode.")).toBeTruthy();
  });
});
