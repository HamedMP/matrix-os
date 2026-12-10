// @vitest-environment jsdom
// P1 (Tests & CI host follow-up): the right panel's Open File on another Matrix computer B was dropped ("not available
// yet"). The host opens it in Files on B through WS-9's location slot, and never navigates the connected computer's
// Files to that path. Faults detected: a file on B opened at the same path on A, or nothing happening at all.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@matrix-os/ui/files-explorer", async (original) => ({ ...(await original<object>()), requestFilesLocation: vi.fn() }));

import { requestFilesLocation } from "@matrix-os/ui/files-explorer";
import { studioHost } from "@matrix-os/ui/studio";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useFilesNavigation } from "@desktop/renderer/src/stores/files-navigation";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

let release: (() => void) | null = null;
afterEach(() => { release?.(); release = null; vi.restoreAllMocks(); });

describe("Electron host openFile", () => {
  it("opens a file on another Matrix computer in Files on that computer, not on the connected one", () => {
    useConnection.setState({ runtimeSlot: "primary" });
    const navigate = vi.spyOn(useFilesNavigation.getState(), "navigate");
    const openTab = vi.spyOn(useTabs.getState(), "openTab");
    release = bindDesktopStudioHost();
    studioHost.host.openFile!("computer:build", "/home/b/site/src/app.ts");
    expect(requestFilesLocation).toHaveBeenCalledWith({ computerId: "computer:build", path: "/home/b/site/src/app.ts" });
    expect(navigate).not.toHaveBeenCalled();
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ kind: "files" }));
  });
});
