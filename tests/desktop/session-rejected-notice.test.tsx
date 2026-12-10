// @vitest-environment jsdom
// t22n P2 (after 56fa2e0fea): when the computer keeps refusing a sign-in the platform still accepts, main sends
// auth:session-rejected; the renderer tells the user and offers 'Sign in again', which drops the credential (profile
// kept) for a fresh sign-in. Faults: the user left signed in with failing requests and no explanation, or the action
// doing nothing.
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const events = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async () => ({ ok: true })),
  onEvent: vi.fn((channel: string, listener: () => void) => { events.set(channel, listener); return () => events.delete(channel); }),
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));

import { toast } from "sonner";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { useSessionRejectedNotice } from "@desktop/renderer/src/features/signin/use-session-rejected-notice";

afterEach(() => { cleanup(); vi.mocked(toast).mockClear(); vi.mocked(invoke).mockClear(); });

describe("useSessionRejectedNotice", () => {
  it("says the computer didn't accept the sign-in and 'Sign in again' starts a fresh sign-in", async () => {
    const { unmount } = renderHook(() => useSessionRejectedNotice());
    events.get("auth:session-rejected")!();
    expect(toast).toHaveBeenCalledTimes(1);
    const [message, options] = vi.mocked(toast).mock.calls[0] as unknown as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe("Your computer didn't accept this sign-in.");
    expect(options.action.label).toBe("Sign in again");
    options.action.onClick();
    expect(invoke).toHaveBeenCalledWith("auth:reauthenticate", {});
    unmount();
    expect(events.has("auth:session-rejected")).toBe(false);
  });
});
