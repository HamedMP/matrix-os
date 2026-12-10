// Outcome (ENG-760, Figma L5.1): Electron's New project sends the Worktree per task choice on every create path the
// gateway contract names (clone, scratch, folder bind), and leaves requests without a choice exactly as before.
// Faults detected: the flag dropped by the board store, the clone helper or the submit helpers; a request without a
// choice gaining one (older launch behavior must stay when omitted).
import { describe, expect, it, vi } from "vitest";
import { submitClone, submitNewFolder, type AddProjectSubmitContext } from "../../desktop/src/renderer/src/features/board/add-project-submit";
import { cloneProject } from "../../desktop/src/renderer/src/features/board/clone-project";
import { useBoard } from "../../desktop/src/renderer/src/stores/board";

vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

const project = { id: "proj_1", slug: "notes", name: "notes" };

function apiAnswering() {
  const post = vi.fn(async (path: string) => (path === "/api/projects/mkdir" ? { path: "code/notes" } : { project }));
  const get = vi.fn(async () => ({ projects: [project] }));
  return { api: { post, get } as unknown as AddProjectSubmitContext["api"], post };
}

function context(api: AddProjectSubmitContext["api"], createProject = vi.fn(async () => ({ ...project, kind: "scratch" as const }))): AddProjectSubmitContext {
  return {
    api, runtimeSlot: "primary", getProjects: () => [], createProject, selectProject: vi.fn(async () => undefined),
    loadProjects: vi.fn(async () => true), openTab: vi.fn(), isCurrent: () => true, setError: vi.fn(), close: vi.fn(),
  };
}

describe("Worktree per task on Electron's create paths", () => {
  it("the clone helper sends it when given, and nothing when not", async () => {
    const { api, post } = apiAnswering();
    await cloneProject({ api, url: "https://github.com/acme/notes", clientRequestId: "req_a", worktreePerTask: true });
    expect(post.mock.calls[0]![1]).toMatchObject({ worktreePerTask: true });
    await cloneProject({ api, url: "https://github.com/acme/notes", clientRequestId: "req_b" });
    expect(post.mock.calls[1]![1]).not.toHaveProperty("worktreePerTask");
  });

  it("submitClone and submitNewFolder pass it through, in the default and a custom folder", async () => {
    const { api, post } = apiAnswering();
    await submitClone(context(api), { url: "https://github.com/acme/notes", name: "notes", displayName: "notes", clientRequestId: "req_c", worktreePerTask: false });
    expect(post.mock.calls.at(-1)![1]).toMatchObject({ worktreePerTask: false });
    const createDefault = vi.fn(async () => ({ ...project, kind: "scratch" as const }));
    await submitNewFolder(context(api, createDefault), { name: "notes", parentPath: "", clientRequestId: "req_d", worktreePerTask: true });
    expect(createDefault).toHaveBeenCalledWith(api, expect.objectContaining({ mode: "scratch", worktreePerTask: true }));
    const createFolder = vi.fn(async () => ({ ...project, kind: "folder" as const }));
    await submitNewFolder(context(api, createFolder), { name: "notes", parentPath: "code", clientRequestId: "req_e", worktreePerTask: true });
    expect(createFolder).toHaveBeenCalledWith(api, expect.objectContaining({ mode: "folder", path: "code/notes", worktreePerTask: true }));
  });

  it("the board store puts it on POST /api/projects only when chosen", async () => {
    const { api, post } = apiAnswering();
    await useBoard.getState().createProject(api, { name: "notes", mode: "scratch", worktreePerTask: true });
    const creates = () => post.mock.calls.filter((call) => call[0] === "/api/projects").map((call) => call[1]);
    expect(creates()[0]).toMatchObject({ mode: "scratch", worktreePerTask: true });
    await useBoard.getState().createProject(api, { name: "notes", mode: "scratch" });
    expect(creates()[1]).not.toHaveProperty("worktreePerTask");
  });
});
