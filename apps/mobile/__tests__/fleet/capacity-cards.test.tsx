const mockAuthenticate = jest.fn();
jest.mock("expo-local-authentication", () => ({ authenticateAsync: (options: unknown) => mockAuthenticate(options) }));
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { MobileCapacitySchema } from "@matrix-os/contracts/mobile";

import { CapacityCards } from "../../components/fleet/CapacityCards";

const GB = 1024 ** 3;
const CAPACITY = MobileCapacitySchema.parse({
  reclaim: [{ id: "rp_1", computerId: "a:mac", computerName: "This computer", pressure: "critical", signal: "", items: [
    { id: "ri_1", kind: "orphaned_dev_server", label: "vite dev server", bytes: 2 * GB, undo: "restart" },
    { id: "ri_2", kind: "stale_build_cache", label: ".next cache", bytes: GB, undo: "rebuilds" },
  ], neverTouched: [], state: "proposed", revision: 7 }],
  jobComputers: [], pausedComputerIds: [],
  plan: { goalId: "goal_1", goalLabel: "Studio v2", suggestion: { jobLabel: "ws9-race", title: "ws9-race needs 7.5 GB", budgetLeftMinor: 1_970, budgetMinor: 2_000, options: [
    { id: "opt_job", kind: "job_computer", title: "16 GB job computer", detail: "16 GB job computer · ~$0.30 · 90d archive.", recommended: true },
  ] } },
});

describe("Native reclaim and job-computer cards (M17.9, Figma 3372:297789)", () => {
  beforeEach(() => mockAuthenticate.mockReset().mockResolvedValue({ success: true }));
  afterEach(cleanup);

  it("reclaims all idle items after Face ID", async () => {
    const onReclaim = jest.fn(async () => undefined);
    render(<CapacityCards capacity={CAPACITY} onReclaim={onReclaim} onApproveJob={jest.fn(async () => undefined)} />);
    expect(screen.getByText("Reclaim 3 GB (2 idle items) · active work untouched.")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Reclaim 3 GB" })); });
    expect(mockAuthenticate).toHaveBeenCalled();
    expect(onReclaim).toHaveBeenCalledWith(CAPACITY.reclaim[0], null);
  });

  it("Choose reclaims only the picked items", async () => {
    const onReclaim = jest.fn(async () => undefined);
    render(<CapacityCards capacity={CAPACITY} onReclaim={onReclaim} onApproveJob={jest.fn(async () => undefined)} />);
    fireEvent.press(screen.getByRole("button", { name: "Choose" }));
    fireEvent.press(screen.getByRole("checkbox", { name: ".next cache, 1 GB" }));
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Reclaim 1 selected" })); });
    expect(onReclaim).toHaveBeenCalledWith(CAPACITY.reclaim[0], ["ri_2"]);
  });

  it("approves the job computer with Face ID, never without it, and Wait hides it", async () => {
    const onApproveJob = jest.fn(async () => undefined);
    mockAuthenticate.mockResolvedValueOnce({ success: false });
    render(<CapacityCards capacity={CAPACITY} onReclaim={jest.fn(async () => undefined)} onApproveJob={onApproveJob} />);
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Approve with Face ID" })); });
    expect(onApproveJob).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Approve with Face ID" })); });
    expect(onApproveJob).toHaveBeenCalledWith("goal_1", "ws9-race");
    fireEvent.press(screen.getByRole("button", { name: "Wait" }));
    expect(screen.queryByText("ws9-race needs 7.5 GB")).toBeNull();
  });
});
