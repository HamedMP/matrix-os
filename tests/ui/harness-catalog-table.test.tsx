// @vitest-environment jsdom
// Figma 93.7 `3512:248904` (Settings › Harnesses): each harness on this computer with where it was found, how many
// models its CLI reports, and its status; a harness not on PATH offers Set path with an inline editor.
// Faults: an unknown observation shown as a number; Set path saving an empty path; no way to cancel the editor.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HarnessCatalogTable, type HarnessCatalogRow } from "../../packages/ui/src/agents-providers/HarnessCatalogTable.js";

afterEach(cleanup);

const rows: HarnessCatalogRow[] = [
  { id: "claude", name: "Claude", mark: { harness: "claude" }, discovery: { state: "found", version: "2.1.4", pathLabel: "~/.local/bin" }, models: { state: "live", count: 6 }, status: "Ready" },
  { id: "kiro", name: "Kiro", mark: { letter: "K" }, discovery: { state: "not_found_on_path" }, models: { state: "unknown" }, status: "Not found" },
  { id: "fx", name: "Fx", mark: { letter: "F" }, discovery: { state: "found", version: "0.4", pathLabel: "~/bin" }, models: { state: "discovering" }, status: "Discovering" },
  { id: "muse", name: "Muse", mark: { letter: "M" }, discovery: { state: "checking" }, models: { state: "unknown" }, status: "Checking" },
];

it("shows found, models and status, never inventing an unknown count", () => {
  render(<HarnessCatalogTable rows={rows} />);
  const table = within(screen.getByRole("table", { name: "Harnesses on this computer" }));
  const claude = table.getByRole("row", { name: /Claude/ });
  expect(within(claude).getByText("2.1.4 · ~/.local/bin")).toBeInTheDocument();
  expect(within(claude).getByText("6 · live")).toBeInTheDocument();
  expect(within(table.getByRole("row", { name: /Fx/ })).getByText("Checking…")).toBeInTheDocument();
  const kiro = table.getByRole("row", { name: /Kiro/ });
  expect(within(kiro).getByText("Not found on PATH")).toBeInTheDocument();
  expect(within(kiro).getByText("—")).toBeInTheDocument();
  expect(within(table.getByRole("row", { name: /Muse/ })).getAllByText("Checking…")).toHaveLength(2);
});

// WS-15: a harness the snapshot runs but active discovery didn't verify reads 'Installed · path unverified', never
// 'Found' (which means discovery passed) and never 'Not found on PATH'.
it("labels an installed harness whose path discovery didn't verify", () => {
  render(<HarnessCatalogTable rows={[{ id: "opencode", name: "OpenCode", mark: { harness: "opencode" },
    discovery: { state: "installed", version: "1.19.6" }, models: { state: "live", count: 13 }, status: "Ready" }]} />);
  const row = screen.getByRole("row", { name: /OpenCode/ });
  expect(within(row).getByText("Installed 1.19.6 · path unverified")).toBeInTheDocument();
});

// WS-15 safety opt-in: an installed executable the trust check rejected reads 'Blocked · unsafe folder', and offers
// Set path like a missing one (only where the computer allows it).
it("labels a blocked harness and offers Set path for it", () => {
  const onSetPath = vi.fn();
  render(<HarnessCatalogTable onSetPath={onSetPath} rows={[{ id: "opencode", name: "OpenCode", mark: { harness: "opencode" },
    discovery: { state: "blocked" }, models: { state: "unknown" }, status: "Ready" }]} />);
  const row = screen.getByRole("row", { name: /OpenCode/ });
  // ui-review t22n: say what happened and what to do; no path or file mode.
  expect(within(row).getByText("Found, but not used: the file or its folder can be changed by other users.")).toBeInTheDocument();
  expect(within(row).getByRole("button", { name: "How to fix OpenCode's location" })).toBeInTheDocument();
  expect(within(row).getByRole("button", { name: "Set path for OpenCode" })).toBeInTheDocument();
});

// ui-review t22n: where Set path isn't offered, the fix tip doesn't mention it.
it("leaves Set path out of the fix tip where it isn't offered", async () => {
  render(<HarnessCatalogTable rows={[{ id: "opencode", name: "OpenCode", mark: { harness: "opencode" },
    discovery: { state: "blocked" }, models: { state: "unknown" }, status: "Ready" }]} />);
  fireEvent.focus(screen.getByRole("button", { name: "How to fix OpenCode's location" }));
  const tip = await screen.findByRole("tooltip");
  expect(tip.textContent).toBe("Install it in a folder only you can change, then Refresh.");
});

it("sets a path for a harness not on PATH, and refuses an empty one", () => {
  const onSetPath = vi.fn();
  render(<HarnessCatalogTable rows={rows} onSetPath={onSetPath} />);
  fireEvent.click(screen.getByRole("button", { name: "Set path for Kiro" }));
  const field = screen.getByRole("textbox", { name: "Path to Kiro" });
  const save = screen.getByRole("button", { name: "Save" });
  expect(save).toBeDisabled();
  fireEvent.change(field, { target: { value: "~/tools/kiro/bin/kiro" } });
  fireEvent.click(save);
  expect(onSetPath).toHaveBeenCalledWith("kiro", "~/tools/kiro/bin/kiro");
  fireEvent.click(screen.getByRole("button", { name: "Set path for Kiro" }));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Path to Kiro" }), { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "Path to Kiro" })).toBeNull();
});

// Lead 93.7 (gallery c9de78e566): status pills carry Figma's tones (Ready green, Sign in orange) and Discovering
// shows a spinner. Fault: every status a grey chip.
it("tones status pills and spins while discovering", () => {
  render(<HarnessCatalogTable rows={[...rows, { ...rows[0]!, id: "cursor", name: "Cursor", mark: { letter: "C" }, status: "Sign in" }]} onSetPath={vi.fn()} />);
  const pill = (name: string, status: string) => within(screen.getByRole("row", { name: new RegExp(`^${name}`) })).getByText(status).closest(".st-pill");
  expect(pill("Claude", "Ready")?.getAttribute("data-tone")).toBe("done");
  expect(pill("Cursor", "Sign in")?.getAttribute("data-tone")).toBe("needs-you");
  expect(pill("Fx", "Discovering")?.querySelector(".matrix-ap-catalog__spinner")).not.toBeNull();
});
