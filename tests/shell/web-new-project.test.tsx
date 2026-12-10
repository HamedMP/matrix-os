// @vitest-environment jsdom
// Outcome: Web Studio's New project (Figma L5.1/L5.2) clones or creates a project on this computer, then opens a
// terminal in that project's own workspace, the same journey as Electron.
// Faults detected: a clone sent to the generic route or without its request id, a scratch create sent as a clone,
// raw gateway error text shown to the user, a malformed answer treated as a project, the terminal opened before
// (or without) the project, a missing terminal reported as a failed create, the sidebar list not refreshed, and a
// node computer's "+" creating on this computer instead of saying it can't (fid-shell).
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createWebProject } from "../../shell/src/lib/web-new-project";

const openWebTerminalInProject = vi.hoisted(() => vi.fn<(project: { slug: string; id?: string }) => Promise<string | null>>());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/components/studio/use-web-studio-terminals", () => ({ openWebTerminalInProject }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };

function gateway(answer: Response) {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: JSON.parse(String(init?.body ?? "{}")) });
    return answer;
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  openWebTerminalInProject.mockReset();
  toastError.mockReset();
});

describe("createWebProject", () => {
  it("clones through the clone route with the repo as its display name and a stable request id", async () => {
    const { calls, fetchImpl } = gateway(Response.json({ project: { slug: "pricing-site", id: "proj_1", name: "pricing-site" } }, { status: 201 }));
    const result = await createWebProject({ kind: "clone", url: "https://github.com/acme/pricing-site", requestId: "req_web_clone_1" }, { gatewayUrl: "http://gw", fetchImpl });
    expect(result).toEqual({ ok: true, project: { slug: "pricing-site", id: "proj_1" } });
    expect(calls).toEqual([{ url: "http://gw/api/projects/clone", method: "POST", body: { url: "https://github.com/acme/pricing-site", displayName: "pricing-site", clientRequestId: "req_web_clone_1" } }]);
  });

  it("creates a scratch project through the generic route", async () => {
    const { calls, fetchImpl } = gateway(Response.json({ project: { slug: "notes" } }, { status: 201 }));
    expect(await createWebProject({ kind: "scratch", name: "notes", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl }))
      .toEqual({ ok: true, project: { slug: "notes" } });
    expect(calls[0]).toEqual({ url: "http://gw/api/projects", method: "POST", body: { name: "notes", mode: "scratch", clientRequestId: "req_web_project_1" } });
  });

  // Figma L5.2 Folder (t14m: From scratch only): make the folder exclusively, then bind it as a folder project.
  it("a scratch project in a Folder is made with mkdir and bound, under ids derived from the request id", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return url.endsWith("/mkdir") ? Response.json({ path: "code/pricing-site" }, { status: 201 }) : Response.json({ project: { slug: "pricing-site", id: "proj_9" } }, { status: 201 });
    }) as unknown as typeof fetch;
    expect(await createWebProject({ kind: "scratch", name: "Pricing site", folder: "code", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl }))
      .toEqual({ ok: true, project: { slug: "pricing-site", id: "proj_9" } });
    expect(calls).toEqual([
      { url: "http://gw/api/projects/mkdir", body: { name: "pricing-site", parent: "code", clientRequestId: "req_web_project_1" } },
      { url: "http://gw/api/projects", body: { name: "Pricing site", mode: "folder", path: "code/pricing-site", clientRequestId: "req_web_project_1_bind" } },
    ]);
  });

  // ENG-760: Worktree per task goes on clone, scratch and the folder bind (not mkdir); omitted when not chosen.
  it("sends Worktree per task on every create request, and never on mkdir", async () => {
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      bodies.push({ url: url.replace("http://gw", ""), body: JSON.parse(String(init?.body ?? "{}")) });
      return url.endsWith("/mkdir") ? Response.json({ path: "code/x" }, { status: 201 }) : Response.json({ project: { slug: "x" } }, { status: 201 });
    }) as unknown as typeof fetch;
    const options = { gatewayUrl: "http://gw", fetchImpl };
    await createWebProject({ kind: "clone", url: "https://github.com/acme/x", requestId: "req_web_clone_1", worktreePerTask: true }, options);
    await createWebProject({ kind: "scratch", name: "x", requestId: "req_web_project_1", worktreePerTask: false }, options);
    await createWebProject({ kind: "scratch", name: "x", folder: "code", requestId: "req_web_project_2", worktreePerTask: true }, options);
    await createWebProject({ kind: "scratch", name: "x", requestId: "req_web_project_3" }, options);
    expect(bodies.map(({ url, body }) => [url, body.worktreePerTask])).toEqual([
      ["/api/projects/clone", true], ["/api/projects", false], ["/api/projects/mkdir", undefined], ["/api/projects", true], ["/api/projects", undefined],
    ]);
  });

  it("a Folder that exists or a parent outside home gets app copy, and nothing is bound", async () => {
    const conflict = gateway(Response.json({ error: { code: "folder_conflict", message: "/home/matrix/home/code/x exists" } }, { status: 409 }));
    expect(await createWebProject({ kind: "scratch", name: "x", folder: "code", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl: conflict.fetchImpl }))
      .toEqual({ ok: false, message: "A folder with that name already exists there." });
    expect(conflict.calls).toHaveLength(1);
    // ENG-760 (WS-4 ebfb533029): binding a populated non-Git folder is refused with project_requires_git.
    const git = gateway(Response.json({ error: { code: "project_requires_git", message: "raw" } }, { status: 409 }));
    expect(await createWebProject({ kind: "scratch", name: "x", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl: git.fetchImpl }))
      .toEqual({ ok: false, message: "Choose an empty folder or a Git repository with a commit." });
    const parent = gateway(Response.json({ error: { code: "invalid_parent", message: "raw" } }, { status: 400 }));
    expect(await createWebProject({ kind: "scratch", name: "x", folder: "nope", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl: parent.fetchImpl }))
      .toEqual({ ok: false, message: "That folder isn't available. Pick a folder in your home, like ~/code." });
  });

  it("maps gateway error codes to app copy and never shows the server's message", async () => {
    const conflict = gateway(Response.json({ error: { code: "slug_conflict", message: "/home/matrix/projects/notes exists" } }, { status: 409 }));
    expect(await createWebProject({ kind: "scratch", name: "notes", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl: conflict.fetchImpl }))
      .toEqual({ ok: false, message: "A project with that name already exists. Choose a different name." });
    const auth = gateway(Response.json({ error: "github_auth_required" }, { status: 401 }));
    expect(await createWebProject({ kind: "clone", url: "https://github.com/acme/private", requestId: "req_web_clone_1" }, { gatewayUrl: "http://gw", fetchImpl: auth.fetchImpl }))
      .toEqual({ ok: false, message: "GitHub isn't connected on this computer. Sign in from the terminal, then try again." });
    const unknown = gateway(Response.json({ error: { code: "postgres_down", message: "ECONNREFUSED 10.0.0.1" } }, { status: 500 }));
    expect(await createWebProject({ kind: "clone", url: "https://github.com/acme/x", requestId: "req_web_clone_1" }, { gatewayUrl: "http://gw", fetchImpl: unknown.fetchImpl }))
      .toEqual({ ok: false, message: "Couldn't clone the repository. Check the link and try again." });
  });

  it("refuses a success without a valid project slug, and a network failure", async () => {
    const malformed = gateway(Response.json({ project: { slug: "../etc" } }, { status: 201 }));
    expect(await createWebProject({ kind: "scratch", name: "x", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl: malformed.fetchImpl }))
      .toEqual({ ok: false, message: "Couldn't create the project. Try again." });
    const offline = vi.fn(async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    expect(await createWebProject({ kind: "scratch", name: "x", requestId: "req_web_project_1" }, { gatewayUrl: "http://gw", fetchImpl: offline }))
      .toEqual({ ok: false, message: "Couldn't reach your Matrix computer. Check the connection and try again." });
  });
});

describe("WebStudioNewProject", () => {
  const THIS = { id: "computer:primary", label: "Main computer", kind: "matrix" as const, connection: "connected" as const };
  const NODE = { id: "node:studio-box", label: "studio-box", kind: "ssh" as const, connection: "connected" as const };
  async function renderDialog(props: { computers?: Array<typeof THIS | typeof NODE>; computerId?: string } = {}) {
    const { WebStudioNewProject } = await import("../../shell/src/components/studio/WebStudioNewProject");
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const onClose = vi.fn();
    render(<QueryClientProvider client={client}><WebStudioNewProject computers={props.computers ?? [THIS]} thisComputerId={THIS.id} {...(props.computerId ? { computerId: props.computerId } : {})} onClose={onClose} /></QueryClientProvider>);
    return { invalidate, onClose };
  }

  it("clones, refreshes the project list, then opens a terminal in the new project and closes", async () => {
    const order: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => { order.push("create"); return Response.json({ project: { slug: "pricing-site", id: "proj_1" } }, { status: 201 }); }));
    openWebTerminalInProject.mockImplementation(async () => { order.push("terminal"); return "tws_a:tt_b"; });
    const { invalidate, onClose } = await renderDialog();
    fireEvent.change(screen.getByPlaceholderText("github.com/owner/repo"), { target: { value: "github.com/acme/pricing-site" } });
    fireEvent.click(screen.getByRole("button", { name: "Clone and open" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(order).toEqual(["create", "terminal"]);
    expect(openWebTerminalInProject).toHaveBeenCalledWith({ slug: "pricing-site", id: "proj_1" });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]!.body))).toMatchObject({ worktreePerTask: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["web-studio-projects"] });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("keeps a created project when its terminal does not open, and says so in a toast", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ project: { slug: "notes" } }, { status: 201 })));
    openWebTerminalInProject.mockResolvedValue(null);
    const { onClose } = await renderDialog();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByPlaceholderText("pricing-site"), { target: { value: "notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toastError).toHaveBeenCalledWith("Created notes, but its terminal didn't open. Open it from the sidebar.");
  });

  it("passes the Folder through, and a retry with a different name uses a new request id", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return Response.json({ error: { code: "folder_conflict", message: "raw" } }, { status: 409 });
    }));
    await renderDialog();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByPlaceholderText("pricing-site"), { target: { value: "notes" } });
    fireEvent.change(screen.getByPlaceholderText("~/projects"), { target: { value: "~/code" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await screen.findByRole("alert");
    fireEvent.change(screen.getByPlaceholderText("pricing-site"), { target: { value: "notes-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[0]).toMatchObject({ name: "notes", parent: "code" });
    expect(bodies[1]).toMatchObject({ name: "notes-2", parent: "code" });
    expect(bodies[1]!.clientRequestId).not.toBe(bodies[0]!.clientRequestId);
  });

  it("shows the mapped error in the dialog and opens no terminal when the create fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "slug_conflict", message: "raw" } }, { status: 409 })));
    const { onClose } = await renderDialog();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByPlaceholderText("pricing-site"), { target: { value: "notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    expect((await screen.findByRole("alert")).textContent).toContain("A project with that name already exists. Choose a different name.");
    expect(openWebTerminalInProject).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a node computer's + preselects it, says projects go on this computer, and Main computer still works", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ project: { slug: "notes" } }, { status: 201 })));
    openWebTerminalInProject.mockResolvedValue("tws_a:tt_b");
    const { onClose } = await renderDialog({ computers: [THIS, NODE], computerId: NODE.id });
    expect(screen.getByRole("button", { name: /^studio-box/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("From the web, new projects go on Main computer for now.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "From scratch" }));
    fireEvent.change(screen.getByPlaceholderText("pricing-site"), { target: { value: "notes" } });
    expect((screen.getByRole("button", { name: "Create project" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Main computer/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
