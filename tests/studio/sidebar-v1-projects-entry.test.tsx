// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";

afterEach(cleanup);

const hosts = [
  { id: "computer:primary", label: "Main computer", kind: "matrix", signedIn: true },
  { id: "local", label: "This computer", kind: "local", signedIn: false },
] as const;

function sidebar(host: typeof hosts[number], onAddProject?: () => void) {
  const { signedIn, ...identity } = host;
  const computer = { ...identity, connection: "connected" as const, projects: [] };
  const onSelect = vi.fn();
  const view = (withProject = false) => {
    const projects = withProject ? [{ id: "proj_release", name: "Release", folder: "projects/release" }] : [];
    const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
      computers: [{ ...computer, projects, terminals: [] }], now: 0,
    }, STUDIO_SIDEBAR_ALL);
    return <StudioSidebar
      computers={[computer]} rows={model.rows} signedIn={signedIn} selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
      search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.5}
      v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect }}
      onAddProject={onAddProject}
    />;
  };
  const mounted = render(view());
  return { onSelect, updateProjectList: () => mounted.rerender(view(true)) };
}

it.each(hosts)("keeps the Projects open action in $label as the empty list fills or collapses", (host) => {
  const openFolder = vi.fn();
  const { onSelect, updateProjectList } = sidebar(host, openFolder);
  const projects = within(screen.getByRole("region", { name: "Projects" }));
  const [plus] = projects.getAllByRole("button", { name: "Open folder…" });
  const disclosure = projects.getByRole("button", { name: "Projects" });
  const empty = within(projects.getByRole("region", { name: "Open a folder to make it a project" }));

  fireEvent.click(plus);
  const openButton = empty.getByRole("button", { name: "Open folder…" });
  expect(openButton.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  fireEvent.click(openButton);
  expect(openFolder).toHaveBeenCalledTimes(2);
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(disclosure);
  expect(projects.queryByText("Open a folder to make it a project")).toBeNull();
  expect(plus).toBeVisible();
  fireEvent.click(disclosure);

  plus.focus();
  updateProjectList();
  expect(projects.getByRole("button", { name: "Release" })).toBeVisible();
  expect(projects.queryByText("Open a folder to make it a project")).toBeNull();
  expect(projects.getByRole("button", { name: "Open folder…" })).toBe(plus);
  expect(plus).toHaveFocus();
  fireEvent.click(plus);
  expect(openFolder).toHaveBeenCalledTimes(3);
  expect(disclosure).toHaveAttribute("aria-expanded", "true");
});

it("keeps the Projects controls visible and disabled until the host binds a folder action", () => {
  sidebar(hosts[1]);
  const projects = within(screen.getByRole("region", { name: "Projects" }));
  const actions = projects.getAllByRole("button", { name: "Open folder…" });
  expect(actions).toHaveLength(2);
  for (const action of actions) expect(action).toBeDisabled();
});
