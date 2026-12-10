// @vitest-environment jsdom
// Figma 99.3: New chat opens an empty Chat on the folder's computer and never opens a stale reply after switching.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerBindingContext, createComputerBindingStore, type ComputerBinding } from "../../packages/ui/src/computers/computer-binding";
import { FOLDER_PAGE_PATH, FolderPageSurface, StudioFolderPageContext, type StudioFolderPageHost } from "../../packages/ui/src/studio/folder-page/folder-page-surface";

const computerId = "computer:primary";
const folderPath = "projects/kiki/repo";
const ownerId = "user_qa";
const timestamp = "2026-12-10T21:47:01.822Z";
const chat = {
  id: "chat_empty", title: "New chat", ownerScope: { type: "personal", ownerId }, lifecycle: "active",
  attention: "none", revision: 1, messageCount: 0, createdAt: timestamp, updatedAt: timestamp,
};

function fixture(request: ComputerBinding["request"], boundComputerId = computerId) {
  const openChat = vi.fn();
  const binding: ComputerBinding = {
    kind: "hosted", computerId: boundComputerId, generation: 1, signal: new AbortController().signal,
    target: { ownerId, machineId: "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77", runtimeSlot: "primary" }, request,
  };
  const store = createComputerBindingStore({ status: "bound", binding });
  const host: StudioFolderPageHost = {
    computerName: () => "Main computer", readFolder: async () => ({ hasMetadata: false, git: false }),
    FilesTab: () => null, useFolderItemCount: () => 0, useFolderLive: () => [],
    openLive: vi.fn(), openChat, useFlagLookup: () => (flag) => flag === "studio_v2_chat",
  };
  render(<ComputerBindingContext.Provider value={store}><StudioFolderPageContext.Provider value={host}>
    <FolderPageSurface active tabId="test" tabRef={{ kind: "builtin", computerId, path: FOLDER_PAGE_PATH, params: { path: folderPath } }} />
  </StudioFolderPageContext.Provider></ComputerBindingContext.Provider>);
  return { binding, store, openChat };
}

afterEach(cleanup);

describe("New chat in an empty folder", () => {
  it("creates one empty Chat with the exact path when clicked and opens the returned id", async () => {
    const request = vi.fn(async () => Response.json({ chat }));
    const { openChat } = fixture(request);
    expect(request).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "New chat" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(openChat).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledExactlyOnceWith("/api/chats", expect.objectContaining({
      method: "POST", body: { clientRequestId: expect.stringMatching(/^req_/), folderPath },
    }));
    expect(openChat).toHaveBeenCalledWith(computerId, chat.id, chat.title);
  });

  it("hides the action when the bound computer differs from the folder's", async () => {
    const request = vi.fn();
    fixture(request, "computer:owned-12345678");
    expect(screen.queryByRole("button", { name: "New chat" })).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
    await act(async () => {});
  });

  it("retries a failed open with the same create request ID", async () => {
    const request = vi.fn<ComputerBinding["request"]>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ chat }));
    const { openChat } = fixture(request);
    const button = screen.getByRole("button", { name: "New chat" });
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    fireEvent.click(button);
    await waitFor(() => expect(openChat).toHaveBeenCalledOnce());
    expect(request.mock.calls[0]?.[1]?.body).toEqual(request.mock.calls[1]?.[1]?.body);
  });

  it("ignores a create response from a superseded computer generation", async () => {
    let reply: (response: Response) => void = () => undefined;
    const request = vi.fn(() => new Promise<Response>(resolve => { reply = resolve; }));
    const { binding, store, openChat } = fixture(request);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    act(() => store.set({ status: "bound", binding: { ...binding, generation: 2 } }));
    await act(async () => { reply(Response.json({ chat })); });
    expect(openChat).not.toHaveBeenCalled();
  });
});
