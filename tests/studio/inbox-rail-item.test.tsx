// @vitest-environment jsdom
// Outcome (fid-shell slice 1c, Hamed's UX research): the cross-computer Inbox is reachable from the rail on both hosts.
// It is offered under "Not pinned" in Customize the rail (like Files) until the owner pins it, and opens the one Inbox
// tab (`__inbox__`) through the bound host. Faults: no rail entry, or one that opens a different/duplicate surface.
import { afterEach, describe, expect, it, vi } from "vitest";
import { railItems, registerStudioBuiltins, studioHost, STUDIO_INBOX_PATH } from "@matrix-os/ui/studio";

const releases: Array<() => void> = [];
afterEach(() => { while (releases.length) releases.pop()!(); });

describe("Inbox rail item", () => {
  it("is offered under Not pinned and opens the Inbox tab through the host", () => {
    registerStudioBuiltins();
    const item = railItems.get("inbox");
    expect(item).toMatchObject({ label: "Inbox", defaultHidden: true });
    const openTab = vi.fn();
    releases.push(studioHost.bind({ openTab, openSettings: vi.fn() }));
    item!.onSelect!();
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ kind: "builtin", path: STUDIO_INBOX_PATH }), expect.anything());
  });
});
