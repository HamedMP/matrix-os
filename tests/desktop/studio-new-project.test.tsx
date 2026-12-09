// @vitest-environment jsdom
// Outcome: Electron Studio's New project clones or creates through the Desktop dialog's submit path and
// opens the project. Faults detected: the clone sent without the parsed URL/slug or request id, the dialog
// closing on a failure, a result that settled on another computer treated as success.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const submit = vi.hoisted(() => ({
  clone: vi.fn(async (ctx: { close: () => void }) => { ctx.close(); }),
  folder: vi.fn(async (ctx: { close: () => void }) => { ctx.close(); }),
}));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@desktop/renderer/src/features/board/add-project-submit", () => ({
  submitClone: (ctx: { close: () => void }, input: unknown) => submit.clone(ctx, input),
  submitNewFolder: (ctx: { close: () => void }, input: unknown) => submit.folder(ctx, input),
}));

import { StudioNewProject } from "@desktop/renderer/src/features/board/StudioNewProject";
import { useConnection } from "@desktop/renderer/src/stores/connection";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  useConnection.setState({ api: {} as never, runtimeSlot: "primary", authGeneration: 1, handle: "ava" } as never);
});
afterEach(() => { cleanup(); submit.clone.mockClear(); submit.folder.mockClear(); });

async function clone(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Repository" }), { target: { value } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clone and open" })); });
}

describe("Electron Studio New project", () => {
  it("clones through the Desktop submit path and closes once the project opened", async () => {
    const onClose = vi.fn();
    render(<StudioNewProject onClose={onClose} />);
    await clone("github.com/northwind/Billing-API");
    expect(submit.clone).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      url: "https://github.com/northwind/Billing-API", name: "billing-api", displayName: "Billing-API", clientRequestId: expect.stringMatching(/^req_/),
    }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("creates from scratch in the default projects folder", async () => {
    render(<StudioNewProject onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Pricing site" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create project" })); });
    expect(submit.folder).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: "Pricing site", parentPath: "" }));
  });

  it("a submit error stays in the dialog", async () => {
    submit.clone.mockImplementationOnce(async (ctx: { close: () => void; setError?: (m: string) => void }) => { (ctx as unknown as { setError: (m: string) => void }).setError("A project named “billing-api” already exists. Choose another name."); });
    const onClose = vi.fn();
    render(<StudioNewProject onClose={onClose} />);
    await clone("northwind/billing-api");
    expect(screen.getByRole("alert")).toHaveTextContent("already exists");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a result that settles after switching computers is not treated as opened", async () => {
    submit.clone.mockImplementationOnce(async (ctx: { close: () => void }) => {
      useConnection.setState({ runtimeSlot: "other" } as never);
      if ((ctx as unknown as { isCurrent: () => boolean }).isCurrent()) ctx.close();
    });
    const onClose = vi.fn();
    render(<StudioNewProject onClose={onClose} />);
    await clone("northwind/billing-api");
    expect(screen.getByRole("alert")).toHaveTextContent("Your computer changed");
    expect(onClose).not.toHaveBeenCalled();
    useConnection.setState({ runtimeSlot: "primary" } as never);
  });
});
