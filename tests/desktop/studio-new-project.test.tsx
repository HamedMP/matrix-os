// @vitest-environment jsdom
// Outcome: Electron Studio's New project clones or creates through the Desktop dialog's submit path and
// opens the project. Faults detected: the clone sent without the parsed URL/slug or request id, the dialog
// closing on a failure, a result that settled on another computer treated as success, a project created on the
// current computer when another computer's "+" opened the dialog (fid-shell), a submit to This Mac.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const submit = vi.hoisted(() => ({
  clone: vi.fn(async (ctx: { close: () => void }) => { ctx.close(); }),
  folder: vi.fn(async (ctx: { close: () => void }) => { ctx.close(); }),
}));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const fleet = vi.hoisted(() => ({ refreshComputer: vi.fn(async () => {}) }));
vi.mock("@desktop/renderer/src/stores/studio/computers", () => ({ desktopComputersStore: fleet }));
vi.mock("@desktop/renderer/src/features/board/add-project-submit", () => ({
  submitClone: (ctx: { close: () => void }, input: unknown) => submit.clone(ctx, input),
  submitNewFolder: (ctx: { close: () => void }, input: unknown) => submit.folder(ctx, input),
}));

import { StudioNewProject } from "@desktop/renderer/src/features/board/StudioNewProject";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useRuntimeComputers } from "@desktop/renderer/src/stores/runtime-computers";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  useConnection.setState({ api: {} as never, runtimeSlot: "primary", authGeneration: 1, handle: "ava" } as never);
});
afterEach(() => { cleanup(); submit.clone.mockClear(); submit.folder.mockClear(); });

async function clone(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Repository" }), { target: { value } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clone and open" })); });
}

describe("Electron Studio New project", () => {
  it("clones through the Desktop submit path and closes once the project opened", async () => {
    const onClose = vi.fn();
    render(<StudioNewProject onClose={onClose} />);
    await clone("github.com/northwind/Billing-API");
    expect(submit.clone).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      url: "https://github.com/northwind/Billing-API", name: "billing-api", displayName: "Billing-API", clientRequestId: expect.stringMatching(/^req_/), worktreePerTask: true,
    }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("creates from scratch in the default projects folder", async () => {
    render(<StudioNewProject onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Pricing site" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    expect(submit.folder).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: "Pricing site", parentPath: "", worktreePerTask: true }));
  });

  // Figma L5.2 Folder (t14m: From scratch only).
  it("a Folder goes through the custom-folder path; a retry with changed input gets a new request id", async () => {
    submit.folder.mockImplementationOnce(async (ctx: { close: () => void }) => { (ctx as unknown as { setError: (m: string) => void }).setError("A folder with that name already exists there."); });
    render(<StudioNewProject onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "notes" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Folder" }), { target: { value: "~/code" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    expect(submit.folder).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ name: "notes", parentPath: "code" }));
    const first = (submit.folder.mock.calls[0]![1] as { clientRequestId: string }).clientRequestId;
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "notes-2" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    const second = (submit.folder.mock.calls[1]![1] as { clientRequestId: string }).clientRequestId;
    expect(second).toMatch(/^req_/);
    expect(second).not.toBe(first);
  });

  it("a submit error stays in the dialog", async () => {
    submit.clone.mockImplementationOnce(async (ctx: { close: () => void; setError?: (m: string) => void }) => { (ctx as unknown as { setError: (m: string) => void }).setError("A project named “billing-api” already exists. Choose another name."); });
    const onClose = vi.fn();
    render(<StudioNewProject onClose={onClose} />);
    await clone("northwind/billing-api");
    expect(screen.getByRole("alert")).toHaveTextContent("already exists");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a result that settles after switching computers is not treated as opened", async () => {
    submit.clone.mockImplementationOnce(async (ctx: { close: () => void }) => {
      useConnection.setState({ runtimeSlot: "other" } as never);
      if ((ctx as unknown as { isCurrent: () => boolean }).isCurrent()) ctx.close();
    });
    const onClose = vi.fn();
    render(<StudioNewProject onClose={onClose} />);
    await clone("northwind/billing-api");
    expect(screen.getByRole("alert")).toHaveTextContent("Your computer changed");
    expect(onClose).not.toHaveBeenCalled();
    useConnection.setState({ runtimeSlot: "primary" } as never);
  });

  describe("target computer (fid-shell: another computer's + created on the current one)", () => {
    const computer = (runtimeSlot: string, label: string, kind: "hosted" | "owned" = "hosted") => ({
      handle: "ava", runtimeSlot, label, kind, availability: "available", gatewayPath: `/vm/ava/~runtime/${runtimeSlot}`, capabilities: [],
    });
    function otherComputerApi(post: ReturnType<typeof vi.fn>) {
      const forRuntime = vi.fn(() => ({ post }));
      useConnection.setState({ api: { forRuntime } as never });
      return forRuntime;
    }
    afterEach(() => {
      useConnection.setState({ api: {} as never, runtimeSlot: "primary" } as never);
      useRuntimeComputers.setState({ computers: [] } as never);
      toast.success.mockClear();
      fleet.refreshComputer.mockClear();
    });

    it("creates on the computer whose + opened it, through that computer's client, and stays on this one", async () => {
      useRuntimeComputers.setState({ computers: [computer("primary", "Main computer"), computer("owned-kiki1", "kiki-staging", "owned")] } as never);
      const post = vi.fn(async () => ({ project: { slug: "notes", name: "notes" } }));
      const forRuntime = otherComputerApi(post);
      const onClose = vi.fn();
      render(<StudioNewProject onClose={onClose} target={{ id: "computer:owned-kiki1", name: "kiki-staging", kind: "owned" }} />);
      expect(screen.getByRole("button", { name: /^kiki-staging/ })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "notes" } });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
      expect(forRuntime).toHaveBeenCalledWith("owned-kiki1");
      expect(post).toHaveBeenCalledWith("/api/projects", expect.objectContaining({ name: "notes", mode: "scratch", clientRequestId: expect.stringMatching(/^req_/), worktreePerTask: true }), expect.anything());
      expect(submit.folder).not.toHaveBeenCalled();
      expect(fleet.refreshComputer).toHaveBeenCalledWith("computer:owned-kiki1");
      expect(toast.success).toHaveBeenCalledWith("Created notes on kiki-staging.");
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("a Folder on another computer is made there with mkdir, then bound as a folder project", async () => {
      useRuntimeComputers.setState({ computers: [computer("primary", "Main computer"), computer("owned-kiki1", "kiki-staging", "owned")] } as never);
      const post = vi.fn(async (path: string) => (path === "/api/projects/mkdir" ? { path: "code/notes" } : { project: { slug: "notes", name: "notes" } }));
      otherComputerApi(post);
      render(<StudioNewProject onClose={vi.fn()} target={{ id: "computer:owned-kiki1", name: "kiki-staging", kind: "owned" }} />);
      fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "notes" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Folder" }), { target: { value: "~/code" } });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
      expect(post.mock.calls.map((call) => call[0])).toEqual(["/api/projects/mkdir", "/api/projects"]);
      expect(post.mock.calls[0]![1]).toMatchObject({ name: "notes", parent: "code" });
      expect(post.mock.calls[0]![1]).not.toHaveProperty("worktreePerTask");
      expect(post.mock.calls[1]![1]).toMatchObject({ name: "notes", mode: "folder", path: "code/notes", worktreePerTask: true });
      expect(toast.success).toHaveBeenCalledWith("Created notes on kiki-staging.");
    });

    it("clones on another computer through its clone route", async () => {
      useRuntimeComputers.setState({ computers: [computer("primary", "Main computer"), computer("owned-kiki1", "kiki-staging", "owned")] } as never);
      const post = vi.fn(async () => ({ project: { slug: "billing-api" } }));
      otherComputerApi(post);
      render(<StudioNewProject onClose={vi.fn()} target={{ id: "computer:owned-kiki1", name: "kiki-staging", kind: "owned" }} />);
      await clone("northwind/billing-api");
      expect(post).toHaveBeenCalledWith("/api/projects/clone", expect.objectContaining({ url: "https://github.com/northwind/billing-api", name: "billing-api", worktreePerTask: true }), expect.anything());
      expect(submit.clone).not.toHaveBeenCalled();
    });

    it("This Mac's + preselects This Mac, says why, and offers the Matrix computers", () => {
      useRuntimeComputers.setState({ computers: [computer("primary", "Main computer")] } as never);
      render(<StudioNewProject onClose={vi.fn()} target={{ id: "local", name: "This Mac", kind: "local" }} />);
      expect(screen.getByRole("button", { name: /^This Mac/ })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("New projects go on a Matrix computer for now.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Clone and open" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: /^Main computer/ }));
      expect(screen.getByRole("button", { name: "Clone and open" })).toBeEnabled();
    });
  });
});
