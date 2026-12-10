import { studioHost } from "@matrix-os/ui/studio";
import { afterEach, expect, it, vi } from "vitest";
import type { OpenFolderDeepLink } from "@desktop/shared/open-folder-deep-link-ipc";
import { wireDesktopOpenFolderLinks } from "@desktop/renderer/src/features/studio/desktop-folder-open";

const { invoke, onEvent, setView, activate, error } = vi.hoisted(() => ({
  invoke: vi.fn(), onEvent: vi.fn(), setView: vi.fn(), activate: vi.fn(), error: vi.fn(),
}));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke, onEvent }));
vi.mock("@desktop/renderer/src/stores/studio/studio-shell", () => ({ useStudioShell: { getState: () => ({ setView }) } }));
vi.mock("@desktop/renderer/src/stores/tabs", () => ({ useTabs: { getState: () => ({ activeTabId: "folder-tab" }) } }));
vi.mock("@desktop/renderer/src/features/studio/studio-actions", () => ({ activateStudioTab: activate }));
vi.mock("sonner", () => ({ toast: { error } }));

afterEach(() => vi.resetAllMocks());

const folderLink = (path: string): OpenFolderDeepLink => ({ kind: "open", computerId: "local", path });

it("opens the latest verified local folder through the registered Studio surface", async () => {
  const openTab = vi.fn();
  const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
  let releaseOld!: (result: { path: string }) => void;
  let receive!: (link: OpenFolderDeepLink) => void;
  onEvent.mockImplementation((_channel, listener) => { receive = listener; return vi.fn(); });
  invoke.mockImplementation((channel, payload) => {
    if (channel === "deeplink:take-open-folder") return Promise.resolve({ link: folderLink("/home/user/old") });
    if (payload.path.endsWith("old")) return new Promise((resolve) => { releaseOld = resolve; });
    return Promise.resolve({ path: "work/new" });
  });
  const dispose = wireDesktopOpenFolderLinks();
  try {
    await vi.waitFor(() => expect(releaseOld).toBeTypeOf("function"));
    receive(folderLink("/home/user/work/new"));
    await vi.waitFor(() => expect(openTab).toHaveBeenCalledOnce());
    releaseOld({ path: "old" });
    await Promise.resolve();
    expect(openTab).toHaveBeenCalledExactlyOnceWith({ kind: "builtin", computerId: "local", path: "__folder__", params: { path: "work/new" } }, { title: "new" });
    expect(setView).toHaveBeenCalledExactlyOnceWith("studio");
    expect(activate).toHaveBeenCalledExactlyOnceWith("folder-tab");
  } finally {
    dispose();
    unbind();
  }
});

it("shows a refusal when main cannot resolve the path and leaves the view alone", async () => {
  const openTab = vi.fn();
  const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
  onEvent.mockReturnValue(vi.fn());
  invoke.mockResolvedValueOnce({ link: folderLink("/outside") }).mockResolvedValueOnce({ path: null });
  const dispose = wireDesktopOpenFolderLinks();
  try {
    await vi.waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith("That folder isn't in This computer's files."));
    expect(setView).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
  } finally {
    dispose();
    unbind();
  }
});
