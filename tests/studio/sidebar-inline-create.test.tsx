// @vitest-environment jsdom
// Slice 1d (Figma 99.2 `3613:967`; contract packages/ui/src/studio/shell/inline-create.ts): "+ New" adds ONE editable
// sidebar row under the computer or folder whose "+" opened it: a mode picker, the input with its prefix and the
// "↵ create on <computer> · esc cancel" hint. Faults detected: the picker offering modes the host did not pass (or
// showing in git-url mode); ↵ submitting an invalid value, not passing an AbortSignal, or leaving the row open after a
// success; a failure not shown inline; Esc leaving a request running or focus lost instead of returning to the "+";
// a blur on an empty row leaving it open; the row placed anywhere but under the place's header (or top of Live); the
// tree's arrow keys acting while typing.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, SidebarInlineCreate, StudioSidebar, type InlineCreateMode, type InlineCreatePlace, type InlineCreateResult,
  type MenuSection, type SidebarComputerSource, type TreeComputer,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
});
afterEach(cleanup);

const PLACE: InlineCreatePlace = { computerId: "computer:main", parentFolder: "code" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function mode(id: InlineCreateMode["id"], label: string, submit: InlineCreateMode["submit"], extra: Partial<InlineCreateMode> = {}): InlineCreateMode {
  return { id, label, placeholder: () => `${label.toLowerCase()} name`, busyLabel: `${label}…`, submit, ...extra };
}

it("New space in the sidebar opens the shared editor, restores focus on Escape, and submits only on Enter", async () => {
  const write = vi.fn(async () => ({ ok: true as const }));
  const computer: TreeComputer = { id: PLACE.computerId, label: "Main", kind: "matrix", connection: "connected", projects: [] };
  function Host() {
    const [restore, setRestore] = React.useState<(() => void) | null>(null);
    return <><StudioSidebar computers={[computer]} rows={[]} selection="all" onSelect={() => undefined} signedIn search="" onSearch={() => undefined}
      split={0.4} groupBy="workspace" onOpen={() => undefined} onToggle={() => undefined}
      onNewSpace={restoreFocus => setRestore(() => restoreFocus)}
      inlineCreate={restore ? { place: PLACE, initialMode: "space", modes: [mode("space", "Space", write)], restoreFocus: restore } : null}
      onInlineCreateClose={() => setRestore(null)} /><button type="button">Next control</button></>;
  }
  render(<Host />);
  const button = screen.getByRole("button", { name: "New space" });
  fireEvent.click(button);
  const input = screen.getByRole("textbox", { name: "Space name" });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: "Should not be created" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(button).toHaveFocus();
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button);
  const next = screen.getByRole("button", { name: "Next control" });
  const queued: FrameRequestCallback[] = [];
  const schedule = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    queued.push(callback);
    return queued.length;
  });
  act(() => next.focus());
  act(() => { for (const callback of queued.splice(0)) callback(0); });
  schedule.mockRestore();
  expect(next).toHaveFocus();
  expect(screen.queryByRole("textbox", { name: "Space name" })).toBeNull();
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button);
  const editable = screen.getByRole("textbox", { name: "Space name" });
  fireEvent.change(editable, { target: { value: "Release queue" } });
  await act(async () => fireEvent.keyDown(editable, { key: "Enter" }));
  expect(write).toHaveBeenCalledExactlyOnceWith("Release queue", PLACE, expect.any(AbortSignal));
  expect(screen.queryByRole("textbox", { name: "Space name" })).toBeNull();
});

describe("SidebarInlineCreate", () => {
  it("shows a picker of the host's modes (not git-url), the prefix and the hint; switching mode keeps the value", () => {
    const folder = mode("folder", "Folder", vi.fn(), { prefix: (place) => `~/${place.parentFolder}/` });
    const terminal = mode("terminal", "Terminal", vi.fn());
    const git = mode("git-url", "From a Git URL", vi.fn());
    render(<SidebarInlineCreate place={PLACE} modes={[folder, terminal, git]} initialMode="folder" computerLabel="Main computer" onClose={vi.fn()} />);
    const picker = screen.getByRole("radiogroup", { name: "What to create" });
    expect(within(picker).getAllByRole("radio").map((button) => button.textContent)).toEqual(["Folder", "Terminal"]);
    expect(within(picker).getByRole("radio", { name: "Folder" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("~/code/")).toBeInTheDocument();
    expect(screen.getByText("↵ create on Main computer · esc cancel")).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "Folder name" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "pantry-ai" } });
    fireEvent.click(within(picker).getByRole("radio", { name: "Terminal" }));
    expect(screen.getByRole("textbox", { name: "Terminal name" })).toHaveValue("pantry-ai");
    expect(screen.queryByText("~/code/")).toBeNull();
  });

  it("git-url mode hides the picker and its hint says clone", () => {
    render(<SidebarInlineCreate place={PLACE} modes={[mode("folder", "Folder", vi.fn()), mode("git-url", "From a Git URL", vi.fn())]} initialMode="git-url" computerLabel="Main computer" onClose={vi.fn()} />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByRole("textbox", { name: "From a Git URL" })).toBeInTheDocument();
    expect(screen.getByText("↵ clone on Main computer · esc cancel")).toBeInTheDocument();
  });

  it("↵ validates first (error inline, no submit), then submits with an AbortSignal, shows the busy label and closes on success", async () => {
    const pending = deferred<InlineCreateResult>();
    const submit = vi.fn((_value: string, _place: InlineCreatePlace, _signal: AbortSignal) => pending.promise);
    const onClose = vi.fn();
    const folder = mode("folder", "Folder", submit, { validate: (value) => (/^[a-z0-9-]+$/.test(value) ? null : "Use letters, digits and dashes.") });
    render(<SidebarInlineCreate place={PLACE} modes={[folder]} initialMode="folder" computerLabel="Main computer" onClose={onClose} />);
    const input = screen.getByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "Bad Name" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("Use letters, digits and dashes.");
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "pantry-ai" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(submit).toHaveBeenCalledWith("pantry-ai", PLACE, expect.any(AbortSignal));
    expect(screen.getByText("Folder…")).toBeInTheDocument();
    await act(async () => { pending.resolve({ ok: true, folder: "code/pantry-ai" }); });
    expect(onClose).toHaveBeenCalledWith({ ok: true, folder: "code/pantry-ai" });
  });

  it("a failed submit shows its error inline and keeps the row; a thrown one shows a generic error", async () => {
    const submit = vi.fn<InlineCreateMode["submit"]>().mockResolvedValueOnce({ ok: false, error: "A folder with that name already exists there." })
      .mockRejectedValueOnce(new Error("boom /home/matrix/secret"));
    const onClose = vi.fn();
    render(<SidebarInlineCreate place={PLACE} modes={[mode("folder", "Folder", submit)]} initialMode="folder" computerLabel="Main computer" onClose={onClose} />);
    const input = screen.getByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "dup" } });
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
    expect(screen.getByRole("alert")).toHaveTextContent("A folder with that name already exists there.");
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't create it. Try again.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("secret");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Esc cancels and aborts a running submit; a blur with an empty value cancels; keys never reach the tree", () => {
    let signal: AbortSignal | null = null;
    const submit = vi.fn((_value: string, _place: InlineCreatePlace, s: AbortSignal) => { signal = s; return new Promise<InlineCreateResult>(() => undefined); });
    const onClose = vi.fn();
    const onTreeKey = vi.fn();
    const { unmount } = render(<div onKeyDown={onTreeKey}><SidebarInlineCreate place={PLACE} modes={[mode("folder", "Folder", submit)]} initialMode="folder" computerLabel="Main computer" onClose={onClose} /></div>);
    const input = screen.getByRole("textbox", { name: "Folder name" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onTreeKey).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(signal!.aborted).toBe(true);
    expect(onClose).toHaveBeenCalledWith(undefined);
    unmount();
    const onBlurClose = vi.fn();
    render(<SidebarInlineCreate place={PLACE} modes={[mode("folder", "Folder", vi.fn())]} initialMode="folder" computerLabel="Main computer" onClose={onBlurClose} />);
    fireEvent.blur(screen.getByRole("textbox", { name: "Folder name" }));
    expect(onBlurClose).toHaveBeenCalledWith(undefined);
  });

  // ui-review P2: Tab from an empty field into the mode picker must not close the row; leaving the row does.
  it("focus moving inside the row keeps it open; focus leaving an empty row closes it", () => {
    const onClose = vi.fn();
    render(<><SidebarInlineCreate place={PLACE} modes={[mode("folder", "Folder", vi.fn()), mode("terminal", "Terminal", vi.fn())]} initialMode="folder" computerLabel="Main computer" onClose={onClose} /><button type="button">outside</button></>);
    const input = screen.getByRole("textbox", { name: "Folder name" });
    const folder = screen.getByRole("radio", { name: "Folder" });
    fireEvent.blur(input, { relatedTarget: folder });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.blur(folder, { relatedTarget: screen.getByRole("button", { name: "outside" }) });
    expect(onClose).toHaveBeenCalledWith(undefined);
  });

  it("Escape cancels from the mode picker without submitting", () => {
    const submit = vi.fn();
    const onClose = vi.fn();
    render(<SidebarInlineCreate place={PLACE} modes={[mode("space", "Space", submit), mode("folder", "Folder", submit)]}
      initialMode="space" computerLabel="Main computer" onClose={onClose} />);
    const picker = screen.getByRole("radio", { name: "Space" });
    picker.focus();
    fireEvent.keyDown(picker, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith(undefined);
    expect(submit).not.toHaveBeenCalled();
  });

  // ui-review nit: the picker is a roving radio group: one tab stop (the checked mode), arrows move and choose.
  it("the mode picker is a roving radio group with arrow keys", () => {
    render(<SidebarInlineCreate place={PLACE} modes={[mode("folder", "Folder", vi.fn()), mode("terminal", "Terminal", vi.fn())]} initialMode="folder" computerLabel="Main computer" onClose={vi.fn()} />);
    const folder = screen.getByRole("radio", { name: "Folder" });
    const terminal = screen.getByRole("radio", { name: "Terminal" });
    expect(folder).toHaveAttribute("tabindex", "0");
    expect(terminal).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(folder, { key: "ArrowRight" });
    expect(terminal).toHaveAttribute("aria-checked", "true");
    expect(terminal).toHaveAttribute("tabindex", "0");
    expect(terminal).toHaveFocus();
    fireEvent.keyDown(terminal, { key: "ArrowRight" });
    expect(folder).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("textbox", { name: "Folder name" })).toBeInTheDocument();
  });
});

describe("StudioSidebar inline create placement", () => {
  const SOURCES: SidebarComputerSource[] = [
    { id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected", projects: [], terminals: [{ id: "w:t1", title: "api", status: "working" }] },
    { id: "computer:build", label: "build-server", kind: "owned", connection: "connected", projects: [], terminals: [{ id: "w:t2", title: "deploy", status: "working" }] },
  ];
  const TREE: TreeComputer[] = SOURCES.map(({ id, label, kind, connection }) => ({ id, label, kind, connection, projects: [] }));
  const rows = (groupBy: "computer" | "space") => buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy, thenBy: "none" }, { computers: SOURCES, now: Date.now() }).rows;
  const folder = mode("folder", "Folder", vi.fn());

  function renderSidebar(groupBy: "computer" | "space", inlineCreate: { place: InlineCreatePlace } | null, onInlineCreateClose = vi.fn(), newMenuFor?: (computerId: string) => readonly MenuSection[]) {
    return render(
      <StudioSidebar computers={TREE} rows={rows(groupBy)} groupBy={groupBy} selection="all" signedIn search="" onSearch={vi.fn()} split={0.4}
        onOpen={vi.fn()} onToggle={vi.fn()} onSelect={vi.fn()} newMenuFor={newMenuFor}
        inlineCreate={inlineCreate ? { ...inlineCreate, modes: [folder], initialMode: "folder" } : null} onInlineCreateClose={onInlineCreateClose} />,
    );
  }

  const order = () => [...document.querySelectorAll<HTMLElement>("[id^='st-row-'], .st-inline-create")]
    .sort((a, b) => parseFloat(a.parentElement!.style.top || "0") - parseFloat(b.parentElement!.style.top || "0"))
    .map((el) => (el.classList.contains("st-inline-create") ? "INLINE" : el.getAttribute("aria-label") ?? ""));

  it("renders under the computer row whose place it is, with the computer named in the hint", () => {
    renderSidebar("computer", { place: { computerId: "computer:build", parentFolder: "" } });
    expect(order()).toEqual(["Live", "Main computer", "api, Working", "build-server", "INLINE", "deploy, Working"]);
    expect(screen.getByText("↵ create on build-server · esc cancel")).toBeInTheDocument();
  });

  it("with no matching header it renders at the top of Live", () => {
    renderSidebar("space", { place: { computerId: "computer:elsewhere", parentFolder: "x" } });
    expect(order().slice(0, 2)).toEqual(["Live", "INLINE"]);
  });

  it("opened from a row's + it sits under that row; Esc closes it and focus returns to that +", async () => {
    const closed = vi.fn();
    function Harness() {
      const [place, setPlace] = React.useState<InlineCreatePlace | null>(null);
      return (
        <StudioSidebar computers={TREE} rows={rows("computer")} groupBy="computer" selection="all" signedIn search="" onSearch={vi.fn()} split={0.4}
          onOpen={vi.fn()} onToggle={vi.fn()} onSelect={vi.fn()}
          newMenuFor={(computerId) => [{ id: "create", items: [{ id: "new-folder", label: "New folder", onSelect: () => setPlace({ computerId, parentFolder: "" }) }] }]}
          inlineCreate={place ? { place, modes: [folder], initialMode: "folder" } : null}
          onInlineCreateClose={(result) => { closed(result); setPlace(null); }} />
      );
    }
    render(<Harness />);
    const plus = screen.getByRole("button", { name: "New in Main computer" });
    fireEvent.pointerDown(plus, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(plus);
    await act(async () => { fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "New folder" })); });
    expect(order()).toEqual(["Live", "Main computer", "INLINE", "api, Working", "build-server", "deploy, Working"]);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Folder name" }), { key: "Escape" });
    expect(closed).toHaveBeenCalledWith(undefined);
    expect(screen.queryByRole("textbox", { name: "Folder name" })).toBeNull();
    expect(screen.getByRole("button", { name: "New in Main computer" })).toHaveFocus();
  });
});
