// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioLibrary, LibrarySessions } from "../../packages/ui/src/studio/shell/StudioLibrary";
import { TabBar, type TabView } from "../../packages/ui/src/studio/shell/TabBar";
import { STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";

afterEach(cleanup);
const computer = { name: "This computer", kind: "local", connection: "connected" } as const;
const tabs: TabView[] = [
  { id: "p", title: "Studio", kind: "project", computer },
  { id: "s", title: "Tests", kind: "terminal", computer },
  { id: "c", title: "Ideas", kind: "chat", computer },
];
function fixture() {
  const activate = vi.fn(),
    close = vi.fn(),
    open = vi.fn(),
    select = vi.fn();
  const props = { tabs, activeId: "s", onActivate: activate, onClose: close };
  render(
    <StudioLibrary
      {...props}
      model={{
        sections: [
          { id: "computers", rows: [{ scope: { kind: "computer", id: "local" }, key: "local", label: "This computer" }] },
        ],
        label: "Everything",
        count: 0,
        rows: [],
        terminalRows: [],
      }}
      selection={STUDIO_SIDEBAR_ALL}
      onSelect={select}
      openScope={open}
      canOpen={() => true}
      onOpen={vi.fn()}
      onNew={vi.fn()}
      onNewChat={vi.fn()}
    >
      <LibrarySessions />
      <TabBar {...props} />
    </StudioLibrary>,
  );
  return { activate, close, open, select };
}
it("separates session tabs, numbers each row independently and closes only the requested row", () => {
  const { activate, close } = fixture();
  expect(within(screen.getByRole("tablist", { name: "Open tabs" })).getAllByRole("tab")).toHaveLength(1);
  fireEvent.keyDown(window, { key: "Alt", code: "AltLeft", altKey: true });
  expect(within(screen.getByRole("tablist", { name: "Session tabs" })).getByText("2")).toBeTruthy();
  fireEvent.keyDown(window, { code: "Digit2", altKey: true });
  expect(activate).toHaveBeenCalledWith("c");
  fireEvent.keyDown(window, { code: "KeyW", altKey: true });
  expect(close).toHaveBeenCalledWith("s");
  fireEvent.keyDown(window, { code: "Digit1", metaKey: true });
  expect(activate).toHaveBeenCalledWith("p");
});
it("opens Computers, leaves the previous selection alone, then selects a visible result", () => {
  const { select, open } = fixture();
  fireEvent.keyDown(window, { code: "KeyC", altKey: true });
  expect(screen.getByRole("heading", { name: "Computers" })).toBeTruthy();
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { code: "Digit1" });
  expect(open).toHaveBeenCalledWith({ kind: "computer", id: "local" });
});
it("does not intercept option typing, composition or keys inside menus", () => {
  const { activate } = fixture();
  const input = document.createElement("input");
  document.body.appendChild(input);
  fireEvent.keyDown(input, { altKey: true, code: "Digit2" });
  fireEvent.keyDown(window, { altKey: true, code: "Digit2", isComposing: true });
  input.remove();
  expect(activate).not.toHaveBeenCalled();
});
it("preserves a preview after using its contents and supports back and forward", () => {
  function Host() {
    const [ids, setIds] = React.useState<string[]>([]);
    const [activeId, setActive] = React.useState<string | null>(null);
    const props = {
      tabs: ids.map((id) => ({ ...tabs[0]!, id, title: id })),
      activeId,
      onActivate: setActive,
      onClose: (id: string) => setIds((all) => all.filter((t) => t !== id)),
    };
    return (
      <StudioLibrary
        {...props}
        model={{
          sections: [
            {
              id: "computers",
              rows: ["Main", "Build", "Local"].map((id) => ({ scope: { kind: "computer" as const, id }, key: id, label: id })),
            },
          ],
          label: "Everything",
          count: 0,
          rows: [],
          terminalRows: [],
        }}
        selection={STUDIO_SIDEBAR_ALL}
        onSelect={() => {}}
        openScope={(s) => {
          setIds((all) => [...all, s.id]);
          setActive(s.id);
        }}
        canOpen={() => true}
        onOpen={vi.fn()}
        onNew={vi.fn()}
        onNewChat={vi.fn()}
      >
        <TabBar {...props} />
        <div className="st-tab-panels">
          <button>Use page</button>
        </div>
      </StudioLibrary>
    );
  }
  render(<Host />);
  const choose = (index: number) => fireEvent.keyDown(window, { ctrlKey: true, metaKey: true, code: "Digit" + index });
  choose(1);
  choose(2);
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  fireEvent.pointerDown(screen.getByText("Use page"));
  choose(3);
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  fireEvent.keyDown(window, { metaKey: true, code: "BracketLeft" });
  expect(screen.getByRole("tab", { selected: true }).textContent).toContain("Build");
  fireEvent.keyDown(window, { metaKey: true, code: "BracketRight" });
  expect(screen.getByRole("tab", { selected: true }).textContent).toContain("Local");
});

it("shows a recoverable Spaces error instead of reporting an empty collection", () => {
  const retry = vi.fn();
  const startTemporary = vi.fn();
  const props = { tabs, activeId: "s", onActivate: vi.fn(), onClose: vi.fn() };
  render(
    <StudioLibrary
      {...props}
      model={{ sections: [], label: "Everything", count: 0, rows: [], terminalRows: [] }}
      spacesState="unavailable"
      retrySpaces={retry}
      startTemporarySpaces={startTemporary}
      selection={STUDIO_SIDEBAR_ALL}
      onSelect={vi.fn()}
      openScope={vi.fn()}
      canOpen={() => true}
      onOpen={vi.fn()}
      onNew={vi.fn()}
      onNewChat={vi.fn()}
    >
      <TabBar {...props} />
    </StudioLibrary>,
  );
  fireEvent.keyDown(window, { code: "KeyS", altKey: true });
  expect(screen.queryByText("No spaces yet.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledOnce();
  expect(startTemporary).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "Use temporary Spaces"}));
  expect(startTemporary).toHaveBeenCalledOnce();
});

it("restores the place on tab selection and keeps matching project folders on different computers distinct", () => {
  const select = vi.fn(),
    open = vi.fn();
  const props = { tabs: [tabs[0]!], activeId: "p", onActivate: vi.fn(), onClose: vi.fn() };
  const projects = ["local", "build"].map((id) => ({
    scope: { kind: "project" as const, id: "repo", computerId: id },
    key: id,
    label: "Studio",
    path: "src/studio",
  }));
  render(
    <StudioLibrary
      {...props}
      model={{ sections: [{ id: "projects", rows: projects }], label: "All", count: 0, rows: [], terminalRows: [] }}
      selection={STUDIO_SIDEBAR_ALL}
      onSelect={select}
      openScope={open}
      canOpen={() => true}
      onOpen={vi.fn()}
      onNew={vi.fn()}
      onNewChat={vi.fn()}
      tabRef={() => ({ kind: "project", computerId: "build", projectId: "repo" })}
    >
      <TabBar {...props} />
    </StudioLibrary>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Studio" }));
  expect(select).toHaveBeenCalledWith(projects[1]!.scope);
  fireEvent.keyDown(window, { code: "KeyP", altKey: true });
  fireEvent.keyDown(window, { code: "Digit2" });
  expect(open).not.toHaveBeenCalled();
  expect(props.onActivate).toHaveBeenCalledWith("p");
});

it("can keep a preview explicitly without visiting its contents", async () => {
  const props = { tabs: [tabs[0]!], activeId: "p", onActivate: vi.fn(), onClose: vi.fn() };
  const tree = (added: boolean) => (
    <StudioLibrary
      {...props}
      tabs={added ? props.tabs : []}
      activeId={added ? "p" : null}
      model={{
        sections: [{ id: "projects", rows: [{ scope: { kind: "project", id: "one" }, key: "one", label: "Studio" }] }],
        label: "All",
        count: 0,
        rows: [],
        terminalRows: [],
      }}
      selection={STUDIO_SIDEBAR_ALL}
      onSelect={vi.fn()}
      openScope={vi.fn()}
      canOpen={() => true}
      onOpen={vi.fn()}
      onNew={vi.fn()}
      onNewChat={vi.fn()}
    >
      <TabBar {...props} />
    </StudioLibrary>
  );
  const { rerender } = render(tree(false));
  fireEvent.keyDown(window, { code: "KeyP", altKey: true });
  fireEvent.keyDown(window, { code: "Digit1" });
  rerender(tree(true));
  const tab = screen.getByRole("tab", { name: "Studio" });
  expect(tab.closest("[data-preview]")).toBeTruthy();
  fireEvent.contextMenu(tab);
  fireEvent.click(await screen.findByText("Keep open"));
  expect(tab.closest("[data-preview]")).toBeNull();
});

it("teaches which close shortcut applies to the active session without changing the tab name", () => {
  fixture();
  const close = screen.getByRole("button", { name: "Close Tests" });
  expect(close.title).toMatch(/⌥W|Alt\+W/);
  fireEvent.keyDown(window, { code: "AltLeft", key: "Alt", altKey: true });
  expect(screen.getByRole("tab", { name: "Tests" }).textContent).toContain("1");
  fireEvent.keyUp(window, { code: "AltLeft", key: "Alt" });
  expect(screen.getByRole("tab", { name: "Tests" }).textContent).not.toContain("1");
});

it("opens a place picker from the top plus and previews the selected computer", async () => {
  const { open } = fixture();
  fireEvent.click(screen.getByRole("button", { name: "Open place" }));
  const search = await screen.findByPlaceholderText("Find computers…");
  fireEvent.change(search, {target:{value:"This"}});
  fireEvent.keyDown(search, {key:"Enter"});
  expect(open).toHaveBeenCalledWith({kind:"computer",id:"local"});
  expect(screen.queryByPlaceholderText("Find computers…")).toBeNull();
});

it("reserves Option navigation in a focused terminal but keeps Option text input in the composer", () => {
  const {close, activate} = fixture();
  const {getByLabelText} = render(<><textarea aria-label="Shell" className="xterm-helper-textarea"/><textarea aria-label="Draft"/></>);
  const key = {altKey:true,code:"KeyW",key:"∑"};
  expect(fireEvent.keyDown(getByLabelText("Draft"),key)).toBe(true);
  expect(close).not.toHaveBeenCalled();
  const shell=getByLabelText("Shell");
  expect(fireEvent.keyDown(shell,key)).toBe(false);
  expect(close).toHaveBeenCalledWith("s");
  fireEvent.keyDown(shell,{altKey:true,code:"Digit2"});
  expect(activate).toHaveBeenCalledWith("c");
});
