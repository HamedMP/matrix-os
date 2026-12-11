// @vitest-environment jsdom
// Figma 99.3: an empty folder's agent dialog opens only after exact registration on the same live runtime.
import React, { startTransition, useLayoutEffect, useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderAgentTaskAction } from "../../packages/ui/src/studio/folder-page/FolderAgentTaskAction";
import type { FolderRegistration } from "../../packages/ui/src/studio/folder-page/FolderShareButton";
import { FOLDER_PAGE_PATH, FolderPageSurface, StudioFolderPageContext, type StudioFolderPageHost } from "../../packages/ui/src/studio/folder-page/folder-page-surface";

const computerId = "computer:primary";
const folderPath = "projects/kiki/repo";
const projectId = "proj_kiki";

type Register = React.ComponentProps<typeof FolderAgentTaskAction>["register"];

function renderFolder(register: Register, ready = true) {
  const openTask = vi.fn(() => true);
  const host: StudioFolderPageHost = {
    computerName: () => "Main computer", readFolder: async () => ({ hasMetadata: false, git: false }),
    FilesTab: () => null, useFolderItemCount: () => 0, useFolderLive: () => [], openLive: vi.fn(),
    useFlagLookup: () => (flag) => flag === "studio_v2_agents",
    StartAgentAction: (props) => <FolderAgentTaskAction {...props} runtimeSlot="primary" ready={ready} register={register} openTask={openTask} />,
  };
  const tree = (path: string) => <StudioFolderPageContext.Provider value={host}>
    <FolderPageSurface active tabId="test" tabRef={{ kind: "builtin", computerId, path: FOLDER_PAGE_PATH, params: { path } }} />
  </StudioFolderPageContext.Provider>;
  const view = render(tree(folderPath));
  return { openTask, showFolder: (path: string) => view.rerender(tree(path)) };
}

afterEach(cleanup);

describe("Start an agent in an empty folder", () => {
  it("registers the exact target once and opens the scoped task only after registration", async () => {
    const register = vi.fn<Register>().mockResolvedValue({ ok: true, path: folderPath, projectId });
    const { openTask } = renderFolder(register);
    expect(register).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "Start an agent" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(openTask).toHaveBeenCalledOnce());
    expect(register).toHaveBeenCalledExactlyOnceWith(computerId, "primary", folderPath, expect.any(AbortSignal));
    expect(openTask).toHaveBeenCalledExactlyOnceWith({ runtimeSlot: "primary", folderPath, projectId });
  });

  it("won't register a folder through a different selected runtime", async () => {
    const register = vi.fn<Register>();
    renderFolder(register, false);
    expect(screen.queryByRole("button", { name: "Start an agent" })).not.toBeInTheDocument();
    expect(register).not.toHaveBeenCalled();
    await act(async () => {});
  });

  it("keeps the task dialog closed for a mismatched canonical folder reply", async () => {
    const register = vi.fn<Register>().mockResolvedValue({ ok: true, path: "projects/fid-j5/repo", projectId });
    const { openTask } = renderFolder(register);
    fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Reopen the folder");
    expect(openTask).not.toHaveBeenCalled();
  });

  it("ignores a registration reply after navigating to a different folder on the same computer", async () => {
    let reply: (response: FolderRegistration) => void = () => undefined;
    const register = vi.fn<Register>(() => new Promise<FolderRegistration>(resolve => { reply = resolve; }));
    const { showFolder, openTask } = renderFolder(register);
    fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
    showFolder("projects/fid-j5/repo");
    expect(register.mock.calls[0]?.[3].aborted).toBe(true);
    await act(async () => { reply({ ok: true, path: folderPath, projectId }); });
    expect(openTask).not.toHaveBeenCalled();
  });

  it("discards a reply during the commit that sends the folder tab to the background", async () => {
    let reply: (response: FolderRegistration) => void = () => undefined;
    const register = vi.fn<Register>(() => new Promise<FolderRegistration>(resolve => { reply = resolve; }));
    const openTask = vi.fn(() => true);
    const onRegistered = vi.fn();
    let background = () => {};
    let finishCommit: () => void = () => {};
    const committed = new Promise<void>(resolve => { finishCommit = resolve; });

    function FolderTab() {
      const [active, setActive] = useState(true);
      useLayoutEffect(() => {
        background = () => startTransition(() => setActive(false));
        if (!active) {
          reply({ ok: true, path: folderPath, projectId });
          queueMicrotask(finishCommit);
        }
      }, [active]);
      return <FolderAgentTaskAction computerId={computerId} path={folderPath} active={active} runtimeSlot="primary"
        ready register={register} onRegistered={onRegistered} openTask={openTask} />;
    }

    render(<FolderTab />);
    fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
    // Let React commit the transition without act flushing passive cleanup ahead of the reply.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    try {
      background();
      await committed;
      expect(openTask).not.toHaveBeenCalled();
      expect(onRegistered).not.toHaveBeenCalled();
      expect(register.mock.calls[0]?.[3].aborted).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
