// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { STUDIO_SIDEBAR_ALL } from "../../model/sidebar-v1";
import { LibraryShell } from "./index";

afterEach(cleanup);

it("opens a new Chat from a Library page even when the host reuses its active tab", () => {
  const newChat = vi.fn();
  render(<LibraryShell
    model={{ rows: [], terminalRows: [], sections: [], label: "", count: 0 }}
    selection={STUDIO_SIDEBAR_ALL} onSelect={vi.fn()} openScope={vi.fn()} canOpen={() => true}
    onOpen={vi.fn()} onActivate={vi.fn()} onClose={vi.fn()} onNew={vi.fn()} onNewChat={newChat}
    tabs={[{ id: "chat", title: "Chat", kind: "chat", computer: { kind: "matrix", name: "Main", connection: "connected" } }]}
    activeId="chat" brand={<span>Matrix</span>} rail={null} onToggleSidebar={vi.fn()}
    main={<label>Ask anything<textarea /></label>}
    renderPage={({ route }) => route.kind === "directory" ? <h1>Projects directory</h1> : null}
  />);
  const library = within(screen.getByRole("complementary", { name: "Library" }));
  fireEvent.click(library.getByRole("button", { name: "Manage projects" }));
  expect(screen.getByRole("heading", { name: "Projects directory" })).toBeTruthy();
  fireEvent.click(library.getByRole("button", { name: /^New chat/ }));
  expect(newChat).toHaveBeenCalledOnce();
  expect(screen.getByRole("textbox", { name: "Ask anything" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Projects directory" })).toBeNull();
});
