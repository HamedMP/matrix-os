// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import {
  buildStudioSidebarV1,
  STUDIO_SIDEBAR_ALL,
  type StudioSidebarV1Scope,
} from "../../packages/ui/src/studio/model/sidebar-v1";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";
import { StudioLibrary } from "../../packages/ui/src/studio/shell/StudioLibrary";
import { LibraryDirectory } from "../../packages/ui/src/studio/shell/LibraryDirectory";

afterEach(cleanup);
const computer = {
  id: "local",
  label: "Laptop",
  kind: "local",
  connection: "connected",
  projects: ["Studio", "Docs", "Mobile", "Website"].map((name) => ({ id: name.toLowerCase(), name })),
  terminals: [{ id: "dev", title: "Dev server", status: "working" }],
} as const;
function Host({ retry = vi.fn(), open = vi.fn(), canOpen = true }) {
  const [selection, select] = useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
  const [search, setSearch] = useState("");
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, { computers: [computer], now: 0 }, selection);
  const scope = { model, selection, onSelect: select };
  return (
    <StudioLibrary
      {...scope}
      spacesState="unavailable"
      retrySpaces={retry}
      tabs={[]}
      activeId={null}
      onActivate={vi.fn()}
      onClose={vi.fn()}
      onOpen={vi.fn()}
      canOpen={() => canOpen}
      openScope={open}
      onNew={vi.fn()}
      onNewChat={vi.fn()}
    >
      <StudioSidebar
        computers={[computer]}
        rows={model.rows}
        signedIn
        selection="all"
        onSelect={vi.fn()}
        onOpen={vi.fn()}
        search={search}
        onSearch={setSearch}
        onToggle={vi.fn()}
        split={0.5}
        v1={scope}
      />
      <LibraryDirectory />
    </StudioLibrary>
  );
}
it("finds a project beyond the shortlist and keeps its place visible after opening", () => {
  const open = vi.fn();
  render(<Host open={open} />);
  const projects = within(screen.getByRole("region", { name: "Projects" }));
  expect(projects.queryByText("Website")).toBeNull();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "webs" } });
  expect(projects.queryByText("Docs")).toBeNull();
  fireEvent.click(projects.getByText("Website"));
  expect(open).toHaveBeenCalledWith({ kind: "project", id: "website", computerId: "local" });
  expect((search as HTMLInputElement).value).toEqual("");
  expect(projects.getByText("Website").closest("button")?.getAttribute("aria-pressed")).toBe("true");
  expect(projects.getByText("Docs")).toBeTruthy();
});
it("keeps the Spaces retry and active computer activity visible without opening a directory", () => {
  const retry = vi.fn();
  render(<Host retry={retry} />);
  const spaces = within(screen.getByRole("region", { name: "Spaces" }));
  fireEvent.click(spaces.getByRole("button", { name: /retry/i }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "All computers" }).textContent).toContain("1 running");
  fireEvent.click(spaces.getByRole("button", { name: "Spaces" }));
  expect(spaces.queryByText(/unavailable/i)).toBeNull();
});
