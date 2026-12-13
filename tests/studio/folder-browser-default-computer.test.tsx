// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  StudioFolderBrowserDialog, useStudioFolderBrowser,
  type StudioFolderBrowserBinding, type StudioFolderBrowserHost, type StudioFolderBrowserInitialContext,
} from "@matrix-os/ui/studio";

// Hamed 2026-12-13: no journey asks for a computer first. Open folder starts browsing the default computer
// (the focused or selected one, else the first online), and switching computers happens inside the folder view.
// Faults caught: a chooser step before browsing, the wrong computer listed, an offline computer offered.

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});
afterEach(cleanup);

function binding(key: string) {
  const lifetime = new AbortController();
  const listFolders = vi.fn<StudioFolderBrowserBinding["listFolders"]>().mockImplementation(async ({ computerId, path }) => ({
    status: "ok", computerId, path, truncated: false, entries: [{ name: `${key}-repo`, isDir: true, isGitRepo: true }],
  }));
  return { key, signal: lifetime.signal, listFolders, openProject: vi.fn().mockResolvedValue({ status: "opened" }) };
}

const computers: StudioFolderBrowserHost["computers"] = [
  { computerId: "local", name: "This computer", availability: "ready" },
  { computerId: "ssh:ci", name: "ci", availability: "ready" },
  { computerId: "computer:primary", name: "Main computer", availability: "offline" },
];

function mount(host: StudioFolderBrowserHost, initial?: StudioFolderBrowserInitialContext) {
  function Root() {
    const controller = useStudioFolderBrowser();
    return <>
      <button onClick={() => controller.open(initial)}>Projects add</button>
      <StudioFolderBrowserDialog controller={controller} host={host} />
    </>;
  }
  render(<Root />);
  fireEvent.click(screen.getByRole("button", { name: "Projects add" }));
}

const modal = () => within(screen.getByRole("dialog", { name: "Open folder" }));

describe("Open folder starts on the default computer", () => {
  it("browses the focused or selected computer at once, without a computer step", async () => {
    const local = binding("local");
    const ci = binding("ci");
    mount({ computers, bindingFor: (id) => id === "ssh:ci" ? ci : local }, { computerId: "ssh:ci" });
    expect(await modal().findByText("ci-repo")).toBeVisible();
    expect(modal().queryByText("Choose the computer where the folder lives.")).toBeNull();
    expect(local.listFolders).not.toHaveBeenCalled();
  });

  it("falls back to the first online computer when none is preferred", async () => {
    const local = binding("local");
    mount({ computers, bindingFor: () => local });
    expect(await modal().findByText("local-repo")).toBeVisible();
  });

  it("switches computers from inside the folder view and never offers an offline one", async () => {
    const local = binding("local");
    const ci = binding("ci");
    mount({ computers, bindingFor: (id) => id === "ssh:ci" ? ci : local }, { computerId: "local" });
    await modal().findByText("local-repo");
    fireEvent.keyDown(modal().getByRole("button", { name: "Computer: This computer" }), { key: "ArrowDown" });
    expect(await screen.findByRole("menuitemradio", { name: /Main computer/ })).toHaveAttribute("data-disabled");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^ci/ }));
    expect(await modal().findByText("ci-repo")).toBeVisible();
    expect(ci.listFolders).toHaveBeenCalledWith({ computerId: "ssh:ci", path: "" }, expect.any(AbortSignal));
  });

  it("explains each computer's state when none can be browsed", () => {
    mount({ computers: computers.map((computer) => ({ ...computer, availability: "offline" as const })), bindingFor: () => null });
    expect(modal().getAllByText(/Offline · Reconnect to browse/).length).toBe(3);
  });
});
