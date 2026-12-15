// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  StudioFolderBrowserDialog, useStudioFolderBrowser,
  type StudioFolderBrowserBinding, type StudioFolderBrowserHost, type StudioFolderBrowserInitialContext,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});
afterEach(cleanup);

function binding(key: string) {
  const lifetime = new AbortController();
  const listFolders = vi.fn<StudioFolderBrowserBinding["listFolders"]>().mockImplementation(async ({ computerId, path }) => ({
    status: "ok", computerId, path, truncated: false,
    entries: path ? [] : [{ name: "repo", isDir: true, isGitRepo: true, branch: key }],
  }));
  const openProject = vi.fn<NonNullable<StudioFolderBrowserBinding["openProject"]>>().mockResolvedValue({ status: "opened" });
  return { key, signal: lifetime.signal, listFolders, openProject, retire: () => lifetime.abort() };
}

const computers: StudioFolderBrowserHost["computers"] = [
  { computerId: "local", name: "This computer", availability: "ready" },
  { computerId: "ssh:ci", name: "ci", availability: "ready" },
  { computerId: "computer:primary", name: "Main computer", availability: "offline" },
];

function mount(host: StudioFolderBrowserHost, initial?: StudioFolderBrowserInitialContext, strict = false) {
  function Root({ adapter }: { adapter: StudioFolderBrowserHost }) {
    const controller = useStudioFolderBrowser();
    return <>
      <button onClick={() => controller.open(initial)}>Projects add</button>
      <StudioFolderBrowserDialog controller={controller} host={adapter} />
    </>;
  }
  const tree = (adapter: StudioFolderBrowserHost) => strict ? <React.StrictMode><Root adapter={adapter} /></React.StrictMode> : <Root adapter={adapter} />;
  const view = render(tree(host));
  const trigger = screen.getByRole("button", { name: "Projects add" });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, replace: (adapter: StudioFolderBrowserHost) => view.rerender(tree(adapter)) };
}

const modal = () => within(screen.getByRole("dialog", { name: "Open folder" }));
const listing = () => modal().getByRole("listbox", { name: "Folders" });
const open = () => modal().getByRole("button", { name: "Open as project" });
const pathField = () => modal().getByRole("textbox", { name: "Folder path" });

describe("shared Studio Open folder", () => {
  it("shows a known Project once with its live branch and keeps a single click on selection", async () => {
    const local = binding("release");
    const known = { path: "repo", label: "repo" };
    mount({ computers: computers.slice(0, 1),
      bindingFor: () => ({ ...local, existingProjects: [known], recentFolders: [known] }) });
    const shortcuts = await modal().findByRole("group", { name: "Recent and existing projects" });
    expect(modal().getAllByRole("option", { name: /repo/ })).toHaveLength(1);
    const repo = within(shortcuts).getByRole("option", { name: "repo", exact: true });
    expect(repo).toHaveAccessibleDescription("~/repo, Existing project, Branch release");
    expect(repo).toHaveTextContent("Existing project");
    expect(repo).toHaveTextContent("release");
    fireEvent.click(repo);
    fireEvent.click(repo);
    expect(repo).toHaveAttribute("aria-selected", "true");
    expect(local.listFolders).toHaveBeenCalledTimes(1);
    expect(local.openProject).not.toHaveBeenCalled();

    fireEvent.doubleClick(repo);
    expect(await modal().findByText("No folders here.")).toBeVisible();
    expect(local.listFolders).toHaveBeenLastCalledWith({ computerId: "local", path: "repo" }, expect.any(AbortSignal));
    expect(local.openProject).not.toHaveBeenCalled();
  });

  it("edits a typed filter without leaving the current folder", async () => {
    const remote = binding("ci");
    remote.listFolders.mockResolvedValue({
      status: "ok", computerId: "ssh:ci", path: "projects", truncated: false,
      entries: [{ name: "repo", isDir: true, isGitRepo: false }],
    });
    mount({ computers: computers.slice(1, 2), bindingFor: () => remote }, { computerId: "ssh:ci", path: "projects" });
    await modal().findByRole("option", { name: "repo" });
    fireEvent.keyDown(listing(), { key: "r" });
    fireEvent.keyDown(listing(), { key: "x" });
    expect(modal().getByRole("status")).toHaveTextContent("No folders match the filter.");
    fireEvent.keyDown(listing(), { key: "Backspace" });
    expect(modal().getByRole("option", { name: "repo" })).toBeVisible();
    expect(pathField()).toHaveValue("~/projects");
    expect(remote.listFolders).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(listing(), { key: "ArrowDown" });
    fireEvent.click(open());
    expect(remote.openProject).toHaveBeenCalledExactlyOnceWith("projects/repo", expect.any(AbortSignal));
  });

  it("explains why the home directory cannot be opened and enables Open after picking a folder", async () => {
    const local = binding("local-main");
    mount({ computers: computers.slice(0, 1), bindingFor: () => local });
    const repo = await modal().findByRole("option", { name: /repo/ });
    expect(open()).toBeDisabled();
    expect(open()).toHaveAccessibleDescription("Choose a folder inside your home to open as a project.");
    expect(local.openProject).not.toHaveBeenCalled();

    fireEvent.click(repo);
    expect(open()).toBeEnabled();
    fireEvent.click(open());
    expect(local.openProject).toHaveBeenCalledExactlyOnceWith("repo", expect.any(AbortSignal));
  });

  it("uses the chosen computer for matching folder names and writes only on explicit Open", async () => {
    const local = binding("local-main");
    const remote = binding("ci-release");
    mount({ computers, bindingFor: (id) => id === "local" ? local : remote }, { computerId: "local" });
    expect(modal().getByRole("button", { name: /Main computer/ })).toBeDisabled();
    fireEvent.click(modal().getByRole("button", { name: /ci/ }));
    fireEvent.click(modal().getByRole("button", { name: "Browse ci" }));

    const repo = await modal().findByRole("option", { name: "repo", exact: true });
    expect(repo).toHaveAccessibleDescription("Git repository, Branch ci-release");
    const branch = within(repo).getByText("ci-release");
    expect(branch).toBeVisible();
    for (const element of [branch, pathField(), modal().getByText("On ci"), modal().getByText("repo")]) {
      expect(element.closest(".ph-no-capture")).toBeInTheDocument();
    }
    expect(remote.listFolders).toHaveBeenCalledWith({ computerId: "ssh:ci", path: "" }, expect.any(AbortSignal));
    expect(local.listFolders).not.toHaveBeenCalled();
    fireEvent.keyDown(listing(), { key: "ArrowDown" });
    expect(modal().getByRole("option", { selected: true })).toHaveTextContent("repo");
    expect(modal().getByText("~/repo").closest(".ph-no-capture")).toBeInTheDocument();
    expect(remote.openProject).not.toHaveBeenCalled();
    fireEvent.click(open());
    expect(remote.openProject).toHaveBeenCalledExactlyOnceWith("repo", expect.any(AbortSignal));
    expect(local.openProject).not.toHaveBeenCalled();
  });

  it("retains normal text editing and lists only a bound canonical path after absolute normalization", async () => {
    const local = binding("local-main");
    const normal = Promise.withResolvers<string | null>();
    const normalizeAbsolutePath = vi.fn(() => normal.promise);
    mount({ computers: computers.slice(0, 1), bindingFor: () => ({ ...local, normalizeAbsolutePath }) });
    await modal().findByText("local-main");
    fireEvent.change(pathField(), { target: { value: "~//" } });
    fireEvent.submit(pathField().closest("form")!);
    expect(modal().getByRole("alert")).toHaveTextContent(/within this computer’s home/);
    expect(normalizeAbsolutePath).not.toHaveBeenCalled();
    fireEvent.change(pathField(), { target: { value: "/Users/test/code" } });
    fireEvent.keyDown(pathField(), { key: "Backspace" });
    expect(local.listFolders).toHaveBeenCalledTimes(1);
    fireEvent.submit(pathField().closest("form")!);
    expect(normalizeAbsolutePath).toHaveBeenCalledWith("/Users/test/code", expect.any(AbortSignal));
    expect(local.listFolders).toHaveBeenCalledTimes(1);
    await act(async () => normal.resolve("code"));
    expect(await modal().findByText("No folders here.")).toBeVisible();
    expect(local.listFolders).toHaveBeenLastCalledWith({ computerId: "local", path: "code" }, expect.any(AbortSignal));
    expect(local.openProject).not.toHaveBeenCalled();
  });

  it("retries the same canonical folder after a timeout and restores the trigger on Escape", async () => {
    const local = binding("local-main");
    local.listFolders.mockResolvedValueOnce({ status: "error", code: "timeout" });
    const { trigger } = mount({ computers: computers.slice(0, 1), bindingFor: () => local }, { computerId: "local", path: "code" });
    expect(await modal().findByRole("alert")).toHaveTextContent(/timed out/);
    fireEvent.click(modal().getByRole("button", { name: "Retry" }));
    expect(await modal().findByText("No folders here.")).toBeVisible();
    expect(local.listFolders.mock.calls.map(([request]) => request.path)).toEqual(["code", "code"]);
    fireEvent(screen.getByRole("dialog", { name: "Open folder" }), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(trigger).toHaveFocus());
  });

  it("does not apply an old listing after the same computer acquires a different binding", async () => {
    const old = binding("old");
    const current = binding("new");
    const pending = Promise.withResolvers<Awaited<ReturnType<StudioFolderBrowserBinding["listFolders"]>>>();
    old.listFolders.mockReturnValue(pending.promise);
    const { replace } = mount({ computers: computers.slice(0, 1), bindingFor: () => old });
    expect(await modal().findByText("Loading folders…")).toBeVisible();
    const signal = old.listFolders.mock.calls[0]?.[1];
    replace({ computers: computers.slice(0, 1), bindingFor: () => current });
    await act(async () => pending.resolve({
      status: "ok", computerId: "local", path: "", entries: [{ name: "stale", isDir: true, isGitRepo: false }], truncated: false,
    }));
    expect(signal?.aborted).toBe(true);
    expect(modal().queryByText("stale")).toBeNull();
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    expect(open()).toBeDisabled();
    expect(current.listFolders).not.toHaveBeenCalled();
  });

  it("retires the directory immediately when the bound transport aborts", async () => {
    const local = binding("local-main");
    mount({ computers: computers.slice(0, 1), bindingFor: () => local });
    await modal().findByText("local-main");
    act(() => local.retire());
    expect(modal().queryByText("local-main")).toBeNull();
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    expect(open()).toBeDisabled();
  });

  it("starts at home when the same computer is chosen after its original binding retires", async () => {
    const original = binding("local-original");
    const replacement = binding("local-replacement");
    const localOnly = computers.slice(0, 1);
    const { replace } = mount({ computers: localOnly, bindingFor: () => original }, { computerId: "local", path: "old-folder" });
    expect(await modal().findByText("No folders here.")).toBeVisible();
    expect(pathField()).toHaveValue("~/old-folder");
    replace({ computers: localOnly, bindingFor: () => replacement });
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    fireEvent.click(modal().getByRole("button", { name: "Choose computer" }));
    expect(replacement.listFolders).not.toHaveBeenCalled();
    fireEvent.click(modal().getByRole("button", { name: "Browse This computer" }));
    expect(await modal().findByText("local-replacement")).toBeVisible();
    expect(pathField()).toHaveValue("~");
    expect(replacement.listFolders).toHaveBeenCalledExactlyOnceWith({ computerId: "local", path: "" }, expect.any(AbortSignal));
  });

  it("keeps one confirmed folder binding across Retry and paging, then requires a new choice after retirement", async () => {
    const local = binding("local-main");
    const remote = binding("ci-inventory");
    const first = binding("ci-first-choice");
    const second = binding("ci-second-choice");
    const onChoose = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    first.listFolders.mockResolvedValueOnce({ status: "error", code: "timeout" }).mockResolvedValueOnce({
      status: "ok", computerId: "ssh:ci", path: "", entries: [], truncated: true, nextCursor: "more",
    });
    mount({ computers, bindingFor: (id) => id === "local" ? local : { ...remote, onChoose } });
    fireEvent.click(modal().getByRole("button", { name: /^ci/ }));
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.click(modal().getByRole("button", { name: "Browse ci" }));
    expect(await modal().findByRole("alert")).toHaveTextContent(/timed out/);
    fireEvent.click(modal().getByRole("button", { name: "Retry" }));
    fireEvent.click(await modal().findByRole("button", { name: "More folders" }));
    expect(await modal().findByText("ci-first-choice")).toBeVisible();
    expect(first.listFolders).toHaveBeenLastCalledWith({ computerId: "ssh:ci", path: "", cursor: "more" }, expect.any(AbortSignal));
    expect(onChoose).toHaveBeenCalledOnce();
    expect(remote.listFolders).not.toHaveBeenCalled();

    act(() => first.retire());
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    fireEvent.click(modal().getByRole("button", { name: "Choose computer" }));
    expect(second.listFolders).not.toHaveBeenCalled();
    fireEvent.click(modal().getByRole("button", { name: "Browse ci" }));
    expect(await modal().findByText("ci-second-choice")).toBeVisible();
    expect(onChoose).toHaveBeenCalledTimes(2);
    act(() => remote.retire());
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    expect(second.listFolders.mock.calls[0]?.[1]?.aborted).toBe(true);
  });

  it("captures a sole ready choice once when Strict Mode replays mount effects", async () => {
    const local = binding("local-inventory");
    const chosen = binding("chosen-local");
    const onChoose = vi.fn(() => chosen);
    const source = { ...local, onChoose };
    const host = { computers: computers.slice(0, 1), bindingFor: () => source };
    const { replace } = mount(host, undefined, true);
    expect(await modal().findByText("chosen-local")).toBeVisible();
    expect(onChoose).toHaveBeenCalledOnce();
    expect(local.listFolders).not.toHaveBeenCalled();
    source.key = "new-local-inventory";
    replace({ ...host });
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    expect(onChoose).toHaveBeenCalledOnce();
  });

  it.each(["unavailable", "replacement"] as const)("keeps a choice retired after %s even if the original source returns", async (interruption) => {
    const original = binding("source-a");
    const first = binding("choice-a");
    const next = binding("choice-new");
    const replacement = binding("source-b");
    const onChoose = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(next);
    const source = { ...original, onChoose };
    const localOnly = computers.slice(0, 1);
    const originalHost = { computers: localOnly, bindingFor: () => source };
    const { replace } = mount(originalHost, { computerId: "local", path: "work" });
    await modal().findByText("No folders here.");
    expect(pathField()).toHaveValue("~/work");
    replace({ computers: localOnly, bindingFor: () => interruption === "replacement" ? replacement : null });
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    expect(source.signal.aborted).toBe(false);
    expect(first.signal.aborted).toBe(false);

    replace(originalHost);
    expect(modal().getByRole("alert")).toHaveTextContent(/connection changed/i);
    expect(first.listFolders).toHaveBeenCalledOnce();
    expect(replacement.listFolders).not.toHaveBeenCalled();
    expect(onChoose).toHaveBeenCalledOnce();

    fireEvent.click(modal().getByRole("button", { name: "Choose computer" }));
    expect(next.listFolders).not.toHaveBeenCalled();
    fireEvent.click(modal().getByRole("button", { name: "Browse This computer" }));
    expect(await modal().findByText("choice-new")).toBeVisible();
    expect(next.listFolders).toHaveBeenCalledExactlyOnceWith({ computerId: "local", path: "" }, expect.any(AbortSignal));
    expect(onChoose).toHaveBeenCalledTimes(2);
  });

  it("skips the chooser when the only verified computer arrives after the dialog opens", async () => {
    const remote = binding("ci-release");
    const remoteOnly = computers.filter(({ computerId }) => computerId === "ssh:ci");
    const { replace } = mount({ computers: [], bindingFor: () => null }, { computerId: "ssh:ci", path: "work" });
    expect(modal().queryByRole("textbox", { name: "Folder path" })).toBeNull();
    replace({ computers: remoteOnly, bindingFor: () => remote });
    expect(await modal().findByText("No folders here.")).toBeVisible();
    expect(pathField()).toHaveValue("~/work");
    expect(remote.listFolders).toHaveBeenCalledExactlyOnceWith({ computerId: "ssh:ci", path: "work" }, expect.any(AbortSignal));
  });

  it("defaults to a late preferred computer until the user chooses another", () => {
    const local = binding("local-main");
    const remote = binding("ci-release");
    const cloud = binding("main-hosted");
    const targets = computers.map((computer) => ({ ...computer, availability: "ready" as const }));
    const bindingFor = (id: string) => id === "local" ? local : id === "ssh:ci" ? remote : cloud;
    const { replace } = mount({ computers: targets.slice(0, 2), bindingFor }, { computerId: "computer:primary" });
    expect(modal().getByRole("button", { name: /This computer/, pressed: true })).toBeVisible();
    replace({ computers: targets, bindingFor });
    expect(modal().getByRole("button", { name: /Main computer/, pressed: true })).toBeVisible();
    fireEvent.click(modal().getByRole("button", { name: /^ci/ }));
    replace({ computers: targets.slice(0, 2), bindingFor });
    replace({ computers: targets, bindingFor });
    expect(modal().getByRole("button", { name: /^ci/, pressed: true })).toBeVisible();
    expect(modal().getByRole("button", { name: "Browse ci" })).toBeEnabled();
  });

  it("requires authorization for slash-only absolute input instead of listing home again", async () => {
    const local = binding("local-main");
    const normalizeAbsolutePath = vi.fn<NonNullable<StudioFolderBrowserBinding["normalizeAbsolutePath"]>>().mockResolvedValue(null);
    mount({ computers: computers.slice(0, 1), bindingFor: () => ({ ...local, normalizeAbsolutePath }) });
    await modal().findByText("local-main");
    fireEvent.change(pathField(), { target: { value: "///" } });
    fireEvent.submit(pathField().closest("form")!);
    expect(await modal().findByRole("alert")).toHaveTextContent(/within this computer’s home/);
    expect(normalizeAbsolutePath).toHaveBeenCalledExactlyOnceWith("/", expect.any(AbortSignal));
    expect(local.listFolders).toHaveBeenCalledOnce();
    expect(open()).toBeDisabled();
  });

  it("refuses an over-limit path without submitting a truncated prefix", async () => {
    const local = binding("local-main");
    const normalizeAbsolutePath = vi.fn<NonNullable<StudioFolderBrowserBinding["normalizeAbsolutePath"]>>();
    mount({ computers: computers.slice(0, 1), bindingFor: () => ({ ...local, normalizeAbsolutePath }) });
    await modal().findByText("local-main");
    const oversized = `/code/${"directory/".repeat(410)}`;
    fireEvent.change(pathField(), { target: { value: oversized } });
    fireEvent.submit(pathField().closest("form")!);
    expect(await modal().findByRole("alert")).toHaveTextContent(/within this computer’s home/);
    expect(pathField()).not.toHaveAttribute("maxlength");
    expect(pathField()).toHaveValue(oversized);
    expect(normalizeAbsolutePath).not.toHaveBeenCalled();
    expect(local.listFolders).toHaveBeenCalledOnce();
    expect(open()).toBeDisabled();
  });

  it("ignores an older error for the same path after the hidden filter changes", async () => {
    const local = binding("local-main");
    const previous = Promise.withResolvers<Awaited<ReturnType<StudioFolderBrowserBinding["listFolders"]>>>();
    local.listFolders.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({
      status: "ok", computerId: "local", path: "", truncated: true, nextCursor: "more",
      entries: [{ name: ".archive", isDir: true, isGitRepo: false }],
    });
    mount({ computers: computers.slice(0, 1), bindingFor: () => local });
    fireEvent.click(modal().getByRole("switch", { name: "Hidden folders" }));
    expect(await modal().findByText(".archive")).toBeVisible();
    await act(async () => previous.resolve({ status: "error", code: "permission_denied" }));
    expect(modal().queryByRole("alert")).toBeNull();
    expect(modal().getByText(/list is limited/)).toBeVisible();
    fireEvent.click(modal().getByRole("button", { name: "More folders" }));
    expect(local.listFolders).toHaveBeenLastCalledWith({
      computerId: "local", path: "", includeHidden: true, cursor: "more",
    }, expect.any(AbortSignal));
  });

  it("does not list a normalized absolute path that resolves after dismissal", async () => {
    const local = binding("local-main");
    const pending = Promise.withResolvers<string | null>();
    const normalizeAbsolutePath = vi.fn<NonNullable<StudioFolderBrowserBinding["normalizeAbsolutePath"]>>()
      .mockReturnValue(pending.promise);
    const { trigger } = mount({ computers: computers.slice(0, 1), bindingFor: () => ({ ...local, normalizeAbsolutePath }) });
    await modal().findByText("local-main");
    fireEvent.change(pathField(), { target: { value: "/Users/test/code" } });
    fireEvent.submit(pathField().closest("form")!);
    fireEvent.click(modal().getByRole("button", { name: "Cancel" }));
    await act(async () => pending.resolve("code"));
    expect(normalizeAbsolutePath.mock.calls[0]?.[1].aborted).toBe(true);
    expect(local.listFolders).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
  });

  it("cannot close a new dialog instance with an earlier Open acknowledgement", async () => {
    const local = binding("local-main");
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof local.openProject>>>();
    local.openProject.mockReturnValue(pending.promise);
    const { trigger } = mount({ computers: computers.slice(0, 1), bindingFor: () => local }, { computerId: "local", path: "work" });
    await modal().findByText("No folders here.");
    fireEvent.click(open());
    expect(modal().getByRole("button", { name: "Opening…" })).toBeDisabled();
    fireEvent.click(modal().getByRole("button", { name: "Cancel" }));
    fireEvent.click(trigger);
    await modal().findByText("No folders here.");
    await act(async () => pending.resolve({ status: "opened" }));
    expect(local.openProject.mock.calls[0]?.[1].aborted).toBe(true);
    expect(open()).toBeEnabled();
  });

  it("creates only in the displayed parent and lists the created folder without opening it", async () => {
    const local = binding("local-main");
    const mkdir = vi.fn<NonNullable<ReturnType<NonNullable<StudioFolderBrowserBinding["createFolderFor"]>>>>()
      .mockResolvedValue({ ok: true, folder: "work/new-folder" });
    mount(
      { computers: computers.slice(0, 1), bindingFor: () => ({ ...local, createFolderFor: (path) => path ? mkdir : null }) },
      { computerId: "local", path: "work" },
    );
    await modal().findByText("No folders here.");
    fireEvent.click(modal().getByRole("button", { name: "New folder" }));
    const name = modal().getByRole("textbox", { name: "Folder name" });
    fireEvent.change(name, { target: { value: "new-folder" } });
    fireEvent.submit(name.closest("form")!);
    expect(mkdir).toHaveBeenCalledWith(
      { computerId: "local", parentFolder: "work", name: "new-folder", requestId: expect.stringMatching(/^req_folder_/) },
      expect.any(AbortSignal),
    );
    await vi.waitFor(() => expect(pathField()).toHaveValue("~/work/new-folder"));
    expect(local.listFolders).toHaveBeenLastCalledWith({ computerId: "local", path: "work/new-folder" }, expect.any(AbortSignal));
    expect(local.openProject).not.toHaveBeenCalled();
  });
});
