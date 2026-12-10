import { afterEach, expect, it, vi } from "vitest";

// Outcome (Figma 11.2): the Web status-bar spend popover ends with "Open AI usage", which opens Settings › AI usage.
// Fault detected: the Web host registered the segment with only its loader, so the popover had no way to the page.
const registerUsageStatusSegment = vi.fn();
const openSettings = vi.fn();
vi.mock("@matrix-os/ui/settings", () => ({ registerUsageStatusSegment }));
vi.mock("@matrix-os/ui/ai-accounts", () => ({ registerAllowanceStatusSegment: vi.fn() }));
vi.mock("@matrix-os/ui/studio", () => ({ studioHost: { host: { openSettings } } }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gateway.test" }));
vi.mock("@/lib/provider-settings-transport", () => ({ createProviderSettingsTransport: () => ({ getSnapshot: vi.fn() }) }));

afterEach(() => vi.clearAllMocks());

it("gives the Web spend popover an Open AI usage action that opens Settings › AI usage", async () => {
  const { ensureShellUsageSegment } = await import("../../shell/src/components/settings/studio-status-usage");
  ensureShellUsageSegment();
  const [, onOpenUsage] = registerUsageStatusSegment.mock.calls[0] ?? [];
  expect(onOpenUsage).toBeTypeOf("function");
  onOpenUsage();
  expect(openSettings).toHaveBeenCalledWith("usage");
});
