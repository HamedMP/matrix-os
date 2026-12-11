// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultSidebarUiConfigV2 } from "@matrix-os/contracts/studio";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";

afterEach(cleanup);

it("uses the owner config for reordered scopes and a filtered upper section while keeping the lower sessions", () => {
  const laptop = { id: "computer:main", label: "Main", kind: "local", connection: "connected", projects: [] } as const;
  const ssh = { ...laptop, id: "computer:build", label: "CI", kind: "ssh" } as const;
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
    computers: [
      { ...laptop, terminals: [{ id: "same-title", title: "Deploy", status: "working" }] },
      { ...ssh, terminals: [{ id: "wanted", title: "Deploy", status: "working" }, { id: "hidden", title: "Logs", status: "working" }] },
    ], now: 0,
  }, STUDIO_SIDEBAR_ALL, { viewConfig: {
    ...defaultSidebarUiConfigV2(), density: "compact", style: { spaceMark: "star" }, layout: { split: 60 },
    sections: [
      { kind: "pinned", hidden: true },
      { kind: "custom", id: "deploys", title: "Deploys", filter: { computerIds: [ssh.id], itemKinds: ["terminal"], titleContains: "deploy" } },
      { kind: "projects" },
      { kind: "computers" },
    ],
  } });
  const onOpen = vi.fn();
  const view = render(<StudioSidebar
    computers={[laptop, ssh]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={onOpen}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.4}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn() }}
  />);
  expect(view.container.querySelector(".st-sidebar-v1")).toHaveAttribute("data-sidebar-density", "compact");
  expect(screen.getByRole("separator", { name: "Resize scopes pane" })).toHaveAttribute("aria-valuenow", "60");
  const top = within(screen.getByRole("region", { name: "Sidebar scopes" }));
  expect(top.getAllByRole("region").map((section) => section.getAttribute("aria-label"))).toEqual(["Deploys", "Projects", "Computers"]);
  const custom = within(top.getByRole("region", { name: "Deploys" }));
  const items = custom.getAllByRole("treeitem");
  expect(items).toHaveLength(1);
  fireEvent.click(items[0]!);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ computerId: ssh.id, session: expect.objectContaining({ id: "wanted" }) }));
  expect(within(screen.getByRole("tree", { name: "Sessions" })).getAllByRole("treeitem")).toHaveLength(3);
  const domIds = view.container.querySelectorAll<HTMLElement>('[role="treeitem"][id]');
  expect(new Set([...domIds].map(({ id }) => id)).size).toBe(domIds.length);
});
