// @vitest-environment jsdom
// Outcome: Figma L5.1/L5.2 New project, from a repo or from scratch, on the computer the user is on.
// Faults detected: a GitHub link in a common form rejected or sent unnormalized, a double submit, the
// dialog closing mid-request, a failed request with no way forward, raw server text reaching the user.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NewProjectDialog, normalizeGitHubRepo } from "../../packages/ui/src/studio/shell/NewProjectDialog";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(cleanup);

function setup(overrides: Partial<React.ComponentProps<typeof NewProjectDialog>> = {}) {
  const props = {
    computer: { name: "Main computer", kind: "matrix" as const },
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
    expect(onClone).toHaveBeenCalledWith({ url: "https://github.com/northwind/billing-api" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).not.toHaveBeenCalled();
    await act(async () => { resolve({ ok: true }); });
    expect(props.onClose).toHaveBeenCalledTimes(1);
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
    expect(props.onCreate).toHaveBeenCalledWith({ name: "pricing-site" });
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
});
