// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { StudioChatDefaults } from "../../packages/ui/src/agents-providers/StudioChatDefaults";
import { canonicalChatProviderCatalogPath } from "../../packages/ui/src/provider-projection-paths";
import { choose, stubPointerCapture } from "./messaging/select-helper";
import { chatDefaultsCatalog, opusDefault } from "./chat/chat-defaults-fixtures";

beforeEach(stubPointerCapture);
const empty = { revision: 3, newChat: null, projects: {} };

it("saves a runnable new-chat model with the owner's revision and the composer's modes", async () => {
  const catalog = chatDefaultsCatalog();
  const request = vi.fn(async (path: string, method: string, body?: unknown) => {
    if (path === canonicalChatProviderCatalogPath()) return catalog;
    if (method === "GET") return empty;
    expect(path).toBe("/api/chat/defaults/new-chat");
    const selection = { ...opusDefault, options: [{ id: "effort", value: "low" }],
      interactionMode: catalog.instances[1]!.supports.interactionModes[0],
      permissionMode: catalog.instances[1]!.supports.permissionModes[0] };
    expect(body).toEqual({ baseRevision: 3, selection });
    return { ...empty, revision: 4, newChat: selection };
  });
  render(<StudioChatDefaults request={request} />);
  await screen.findByRole("combobox", { name: "New chats use" });
  await choose("New chats use", "Claude fixture · Claude Opus 5");
  await waitFor(() => expect(screen.getByRole("combobox").textContent).toContain("Claude Opus 5"));
  expect(request).toHaveBeenCalledTimes(3);
});

it("refreshes a stale owner revision and lets the owner retry against the updated choice", async () => {
  let reads = 0;
  const put = vi.fn().mockRejectedValueOnce({ httpStatus: 409, detail: "chat_conflict" }).mockResolvedValueOnce({ ...empty, revision: 8 });
  const request = vi.fn(async (path: string, method: string, body?: unknown) => {
    if (path === canonicalChatProviderCatalogPath()) return chatDefaultsCatalog();
    if (method === "GET") return { ...empty, revision: ++reads === 1 ? 3 : 7, newChat: opusDefault };
    return put(body);
  });
  render(<StudioChatDefaults request={request} />);
  await screen.findByRole("combobox");
  await choose("New chats use", "Last choice on this device");
  await screen.findByText(/Defaults changed/);
  await choose("New chats use", "Last choice on this device");
  await waitFor(() => expect(put).toHaveBeenLastCalledWith({ baseRevision: 7, selection: null }));
});

it("allows a retry after the selected computer cannot load its defaults", async () => {
  let available = false;
  const request = vi.fn(async (path: string) => {
    if (path === canonicalChatProviderCatalogPath()) return chatDefaultsCatalog();
    if (!available) throw new Error("offline");
    return empty;
  });
  render(<StudioChatDefaults request={request} />);
  await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByRole("combobox")).toBeNull();
  available = true;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("combobox");
});

it("keeps a retired saved model visible until the owner clears or replaces it", async () => {
  const puts = vi.fn();
  const request = async (path: string, method: string) => {
    if (path === canonicalChatProviderCatalogPath()) return chatDefaultsCatalog();
    if (method === "PUT") puts();
    return { ...empty, newChat: { ...opusDefault, model: "retired" } };
  };
  render(<StudioChatDefaults request={request} />);
  expect((await screen.findByRole("combobox")).textContent).toContain("Saved model unavailable");
  expect(puts).not.toHaveBeenCalled();
});

it("refreshes the available models after the writer refuses a route withdrawn during selection", async () => {
  let withdrawn = false;
  const request = async (path: string, method: string) => {
    if (path === canonicalChatProviderCatalogPath()) {
      return chatDefaultsCatalog(catalog => {
        if (withdrawn) catalog.instances[1]!.models = catalog.instances[1]!.models.filter(model => model.id !== "claude-opus-5");
      });
    }
    if (method === "PUT") {
      withdrawn = true;
      throw { status: 400, code: "provider_unavailable" };
    }
    return empty;
  };
  render(<StudioChatDefaults request={request} />);
  await screen.findByRole("combobox");
  await choose("New chats use", "Claude fixture · Claude Opus 5");
  await screen.findByText("That model is no longer available. Choose another model.");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  await screen.findByRole("option", { name: "Claude fixture · Claude Sonnet 5" });
  expect(screen.queryByRole("option", { name: "Claude fixture · Claude Opus 5" })).toBeNull();
});

it("pins and clears a named project's model independently of the owner's new-chat default", async () => {
  const put = vi.fn();
  const request = async (path: string, method: string, body?: unknown) => {
    if (path === canonicalChatProviderCatalogPath()) return chatDefaultsCatalog();
    if (path === "/api/workspace/projects") return { projects: [{ id: "proj_labs", name: "Design lab" }] };
    if (method === "GET") return empty;
    expect(path).toBe("/api/chat/defaults/projects/proj_labs");
    const change = body as { baseRevision: number; selection: typeof opusDefault | null };
    put(change);
    return { ...empty, revision: change.baseRevision + 1,
      projects: change.selection ? { proj_labs: { selection: change.selection, source: "setting" } } : {} };
  };
  render(<StudioChatDefaults request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Manage project models" }));
  await screen.findByRole("combobox", { name: "Project" });
  await choose("Project", "Design lab");
  await choose("Model for Design lab", "Claude fixture · Claude Opus 5");
  await waitFor(() => expect(put).toHaveBeenLastCalledWith({ baseRevision: 3, selection: expect.objectContaining({ model: "claude-opus-5" }) }));
  await choose("Model for Design lab", "Use project recall");
  await waitFor(() => expect(put).toHaveBeenLastCalledWith({ baseRevision: 4, selection: null }));
  expect(screen.getByRole("combobox", { name: "New chats use" }).textContent).toContain("Last choice");
});

it("clears saved models for an archived project and a project unavailable on this computer", async () => {
  const projects: Record<string, {selection: typeof opusDefault; source: "setting"}> = {
    proj_archive: { selection: opusDefault, source: "setting" }, proj_other: { selection: opusDefault, source: "setting" },
  };
  let revision = 3;
  const request = async (path: string, method: string, body?: unknown) => {
    if (path === canonicalChatProviderCatalogPath()) return chatDefaultsCatalog();
    if (path === "/api/workspace/projects") return { projects: [] };
    if (path === "/api/workspace/projects?visibility=archived") return { projects: [{ id: "proj_archive", name: "Old designs" }] };
    if (method === "PUT") {
      expect(body).toEqual({ baseRevision: revision, selection: null });
      delete projects[path.split("/").at(-1)!];
      revision++;
    }
    return { ...empty, revision, projects };
  };
  render(<StudioChatDefaults request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Manage project models" }));
  await screen.findByRole("combobox", { name: "Project" });
  for (const name of ["Old designs (archived)", "Unavailable project (proj_other)"]) {
    await choose("Project", name);
    fireEvent.click(screen.getByRole("button", { name: "Clear saved model" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Clear saved model" })).toBeNull());
  }
  expect(projects).toEqual({});
});

it("clears owner and project defaults by revision while both inventories are unavailable", async () => {
  const project = { selection: opusDefault, source: "setting" };
  let state = { ...empty, revision: 5, newChat: opusDefault as typeof opusDefault | null, projects: { proj_old: project } as Record<string, typeof project> };
  const request = async (path: string, method: string, body?: unknown) => {
    if (path === canonicalChatProviderCatalogPath() || path.startsWith("/api/workspace/projects")) throw new Error("offline");
    if (method === "PUT") {
      expect(body).toEqual({ baseRevision: state.revision, selection: null });
      state = path.endsWith("/new-chat") ? { ...state, revision: 6, newChat: null } : { ...state, revision: 7, projects: {} };
    }
    return state;
  };
  render(<StudioChatDefaults request={request} />);
  await screen.findByRole("combobox", { name: "New chats use" });
  await choose("New chats use", "Last choice on this device");
  await waitFor(() => expect(state.revision).toBe(6));
  fireEvent.click(screen.getByRole("button", { name: "Manage project models" }));
  await screen.findByRole("combobox", { name: "Project" });
  await choose("Project", "Unavailable project (proj_old)");
  fireEvent.click(screen.getByRole("button", { name: "Clear saved model" }));
  await waitFor(() => expect(state).toEqual({ ...empty, revision: 7 }));
});

// Lead #14d (c): on QA Laptop 'Could not load chat defaults.' sat outside the card's padding and differed from the
// Computers Defaults card. A load failure is one padded row, 'Defaults are unavailable', with its Retry; any other
// message is padded like a row. Faults: an unpadded line under the card; two wordings for one state.
it("shows a load failure as one padded 'Defaults are unavailable' row with Retry", async () => {
  const request = vi.fn(async (path: string) => {
    if (path === canonicalChatProviderCatalogPath()) return chatDefaultsCatalog();
    throw new Error("offline");
  });
  const { container } = render(<StudioChatDefaults request={request} />);
  const retry = await screen.findByRole("button", { name: "Retry" });
  const row = retry.closest(".mx-settings-row");
  expect(row?.textContent).toContain("Defaults are unavailable");
  expect(row?.textContent).toContain("couldn't be reached. Try again.");
  expect(screen.queryByText("Could not load chat defaults.")).toBeNull();
  for (const status of container.querySelectorAll('[role="status"]')) expect(status.closest(".mx-settings-row")).not.toBeNull();
});
