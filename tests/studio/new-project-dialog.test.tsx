// @vitest-environment jsdom
// Outcome: Figma L5.1/L5.2 New project, from a repo or from scratch, on the computer the user picked (preselected from
// the "+" that opened it).
// Faults detected: a GitHub link in a common form rejected or sent unnormalized, a double submit, the
// dialog closing mid-request, a failed request with no way forward, raw server text reaching the user, a project
// created on the current computer when another one was chosen, a submit to a computer that cannot take one.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NewProjectDialog, normalizeGitHubRepo, normalizeProjectFolder } from "../../packages/ui/src/studio/shell/NewProjectDialog";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(cleanup);

function setup(overrides: Partial<React.ComponentProps<typeof NewProjectDialog>> = {}) {
  const props = {
    computers: [{ id: "computer:primary", name: "Main computer", kind: "matrix" as const, connection: "connected" as const }],
    onClone: vi.fn(async () => ({ ok: true as const })),
    onCreate: vi.fn(async () => ({ ok: true as const })),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<NewProjectDialog {...props} />);
  return props;
}

describe("normalizeGitHubRepo", () => {
  it("accepts the forms people paste and returns the https link", () => {
    for (const input of ["github.com/northwind/billing-api", "https://github.com/northwind/billing-api.git", "northwind/billing-api", " https://github.com/northwind/billing-api/ "]) {
      expect(normalizeGitHubRepo(input)).toBe("https://github.com/northwind/billing-api");
    }
  });
  it("rejects other hosts, paths and empty input", () => {
    for (const input of ["", "gitlab.com/a/b", "github.com/a", "https://github.com/a/b/tree/main", "a b/c"]) expect(normalizeGitHubRepo(input)).toBeNull();
  });
});

describe("normalizeProjectFolder", () => {
  it("reads home-relative folders the way people type them", () => {
    expect(normalizeProjectFolder("")).toBe("");
    expect(normalizeProjectFolder("  ")).toBe("");
    expect(normalizeProjectFolder("~")).toBe("");
    expect(normalizeProjectFolder("~/code")).toBe("code");
    expect(normalizeProjectFolder("~/code/clients/")).toBe("code/clients");
    expect(normalizeProjectFolder("code")).toBe("code");
  });
  it("refuses folders outside home", () => {
    for (const input of ["/etc", "~/../x", "../x", "code/../..", "code//x", "~root/x", "./code"]) expect(normalizeProjectFolder(input)).toBeNull();
  });
});

describe("New project (L5.1/L5.2)", () => {
  it("clones a repo on the current computer with one request", async () => {
    let resolve!: (value: { ok: true }) => void;
    const onClone = vi.fn(() => new Promise<{ ok: true }>((r) => { resolve = r; }));
    const props = setup({ onClone });
    expect(screen.getByRole("dialog", { name: "New project" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "From a repo" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Main computer")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Repository" }), { target: { value: "github.com/northwind/billing-api" } });
    fireEvent.click(screen.getByRole("button", { name: "Clone and open" }));
    fireEvent.click(screen.getByRole("button", { name: "Cloning…" }));
    expect(onClone).toHaveBeenCalledTimes(1);
    expect(onClone).toHaveBeenCalledWith({ url: "https://github.com/northwind/billing-api", computerId: "computer:primary", worktreePerTask: true });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).not.toHaveBeenCalled();
    await act(async () => { resolve({ ok: true }); });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  // QA receipt 3835b447f6: the dialog opened with the focus ring on the "From a repo" tab; Figma L5.1/L5.2 has the
  // field active, so typing starts right away.
  it("opens with the Repository field focused, and From scratch moves focus to Name", () => {
    setup();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Repository" }));
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" }));
  });

  it("a link that is not a GitHub repo says so and sends nothing", () => {
    const props = setup();
    fireEvent.change(screen.getByRole("textbox", { name: "Repository" }), { target: { value: "gitlab.com/a/b" } });
    fireEvent.click(screen.getByRole("button", { name: "Clone and open" }));
    expect(screen.getByRole("textbox", { name: "Repository" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Use a GitHub link like github.com/owner/repo.")).toBeInTheDocument();
    expect(props.onClone).not.toHaveBeenCalled();
  });

  it("creates from scratch with a name", async () => {
    const props = setup();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "pricing-site" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    expect(props.onCreate).toHaveBeenCalledWith({ name: "pricing-site", computerId: "computer:primary", folder: "", worktreePerTask: true });
    expect(props.onClose).toHaveBeenCalled();
  });

  it("a failed request keeps the dialog open with the host's message, and long or empty text falls back", async () => {
    const onClone = vi.fn(async () => ({ ok: false as const, message: "That repository was not found." }));
    const props = setup({ onClone });
    fireEvent.change(screen.getByRole("textbox", { name: "Repository" }), { target: { value: "northwind/missing" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clone and open" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("That repository was not found.");
    expect(props.onClose).not.toHaveBeenCalled();
    onClone.mockResolvedValueOnce({ ok: false, message: "x".repeat(400) });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clone and open" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't create the project. Try again.");
  });

  const fleet = [
    { id: "computer:primary", name: "Main computer", kind: "matrix" as const, connection: "connected" as const },
    { id: "computer:kiki", name: "kiki-staging", kind: "owned" as const, connection: "connected" as const },
    { id: "local", name: "This Mac", kind: "local" as const, connection: "connected" as const, unavailable: "New projects go on a Matrix computer for now." },
  ];

  it("starts on the computer whose + opened it, and the chips switch the target", async () => {
    const props = setup({ computers: fleet, computerId: "computer:kiki" });
    const chip = (name: RegExp) => screen.getByRole("button", { name });
    expect(chip(/^kiki-staging/)).toHaveAttribute("aria-pressed", "true");
    expect(chip(/^Main computer/)).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "notes" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    expect(props.onCreate).toHaveBeenLastCalledWith({ name: "notes", computerId: "computer:kiki", folder: "", worktreePerTask: true });
    cleanup();
    const again = setup({ computers: fleet, computerId: "computer:kiki" });
    fireEvent.click(screen.getByRole("button", { name: /^Main computer/ }));
    expect(screen.getByRole("button", { name: /^Main computer/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("textbox", { name: "Repository" }), { target: { value: "northwind/billing-api" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clone and open" })); });
    expect(again.onClone).toHaveBeenCalledWith({ url: "https://github.com/northwind/billing-api", computerId: "computer:primary", worktreePerTask: true });
  });

  it("a computer that cannot take a project says why and cannot be submitted to", () => {
    const props = setup({ computers: fleet, computerId: "local" });
    expect(screen.getByRole("button", { name: /^This Mac/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("New projects go on a Matrix computer for now.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Repository" }), { target: { value: "northwind/billing-api" } });
    expect(screen.getByRole("button", { name: "Clone and open" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /^Main computer/ }));
    expect(screen.queryByText("New projects go on a Matrix computer for now.")).toBeNull();
    expect(screen.getByRole("button", { name: "Clone and open" })).toBeEnabled();
    expect(props.onClone).not.toHaveBeenCalled();
  });

  it("an unknown target falls back to the first computer that can take a project", () => {
    setup({ computers: [fleet[2]!, fleet[0]!], computerId: "computer:gone" });
    expect(screen.getByRole("button", { name: /^Main computer/ })).toHaveAttribute("aria-pressed", "true");
  });

  // Figma L5.2 Folder (t14m: From scratch only; a clone has no destination yet).
  it("From scratch takes a Folder in home, shows where the project goes, and passes it home-relative", async () => {
    const props = setup();
    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    const folder = screen.getByRole("textbox", { name: "Folder" });
    expect(folder).toHaveAttribute("placeholder", "~/projects");
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Pricing site" } });
    expect(screen.getByText("Creates ~/projects/pricing-site.")).toBeInTheDocument();
    fireEvent.change(folder, { target: { value: "~/code/" } });
    expect(screen.getByText("Creates ~/code/pricing-site.")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    expect(props.onCreate).toHaveBeenCalledWith({ name: "Pricing site", computerId: "computer:primary", folder: "code", worktreePerTask: true });
  });

  it("a Folder outside home says so and sends nothing", () => {
    const props = setup();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "notes" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Folder" }), { target: { value: "/etc" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    expect(screen.getByRole("textbox", { name: "Folder" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Use a folder in your home, like ~/code.")).toBeInTheDocument();
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  // ENG-760 (WS-4 contract): Figma L5.1 shows Worktree per task ON, so the dialog sends true unless switched off.
  it("Worktree per task is on by default and its value goes with the request", async () => {
    const props = setup();
    const toggle = screen.getByRole("switch", { name: "Worktree per task" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Isolated branch and folder per session.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.click(screen.getByRole("switch", { name: "Worktree per task" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "notes" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    expect(props.onCreate).toHaveBeenCalledWith({ name: "notes", computerId: "computer:primary", folder: "", worktreePerTask: false });
  });
});
