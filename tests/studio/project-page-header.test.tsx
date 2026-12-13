// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioProjectPageSurface } from "../../packages/ui/src/studio/project-page/StudioProjectPage";
import { StudioProjectPageContext, studioProjectPageRef, type StudioProjectPageHost } from "../../packages/ui/src/studio/project-page/project-page-host";

// Hamed 2026-12-13: the project page should look like V1 Figma 5.4: the header names the branch and offers New chat
// and New terminal; the summary says where the project is checked out. Faults caught: no way to start work from the
// project, a terminal opened somewhere other than the home checkout, and the old summary wording.
afterEach(cleanup);

const checkout = { projectId: "proj_matrix", checkoutId: "checkout_home", computerId: "local", path: "/Users/h/code/matrix-os",
  git: { branch: "main", ahead: 2, behind: 0, status: "dirty" } } as const;
const project = { projectId: "proj_matrix", name: "matrix-os", homeComputerId: "local", homeState: "ready",
  checkouts: [checkout], targets: [{ computerId: "local", state: { status: "ready", checkouts: [{ projectId: "proj_matrix", checkoutId: "checkout_home", computerId: "local" }] } }] };

function renderPage(extra: Partial<StudioProjectPageHost> = {}) {
  const host: StudioProjectPageHost = {
    catalog: { key: "owner", signal: new AbortController().signal, readProject: vi.fn().mockResolvedValue(project) } as never,
    computerFor: () => ({ name: "hmp" }), cloneBindingFor: () => null, ...extra,
  };
  render(<StudioProjectPageContext.Provider value={host}>
    <StudioProjectPageSurface tabRef={studioProjectPageRef("proj_matrix", "local")!} active />
  </StudioProjectPageContext.Provider>);
  return host;
}

describe("project page header (Figma 5.4)", () => {
  it("names the branch and the home computer, and says where the project is checked out", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { name: "matrix-os" })).toBeVisible();
    expect(screen.getByText("Home: hmp")).toBeVisible();
    expect(screen.getByLabelText("Branch main")).toBeVisible();
    expect(screen.getByText("matrix-os is checked out on 1 computer")).toBeVisible();
  });

  it("starts a chat and a terminal in the home checkout from the header", async () => {
    const openTerminal = vi.fn();
    const newChat = vi.fn();
    renderPage({ openTerminal, newChat });
    fireEvent.click(await screen.findByRole("button", { name: "New terminal" }));
    expect(openTerminal).toHaveBeenCalledWith(checkout);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(newChat).toHaveBeenCalledWith(project.projectId);
  });

  it("hides New terminal for a checkout the host can't start one in", async () => {
    renderPage({ openTerminal: vi.fn(), canOpenTerminal: () => false, newChat: vi.fn() });
    await screen.findByRole("heading", { name: "matrix-os" });
    expect(screen.queryByRole("button", { name: "New terminal" })).toBeNull();
    expect(screen.getByRole("button", { name: "New chat" })).toBeVisible();
  });

  it("leaves the actions out where the host has none", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "matrix-os" });
    expect(screen.queryByRole("button", { name: "New terminal" })).toBeNull();
  });
});
