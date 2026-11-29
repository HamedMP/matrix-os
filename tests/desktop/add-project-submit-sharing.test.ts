import { describe, expect, it, vi } from "vitest";
import { openExistingProject, submitClone, submitExistingFolder, type AddProjectSubmitContext } from "@matrix-os/ui";
import { createDesktopAddProjectContext } from "../../desktop/src/renderer/src/features/board/add-project-adapter";
import { useBoard } from "../../desktop/src/renderer/src/stores/board";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { cloneProject } from "../../desktop/src/renderer/src/features/board/clone-project";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import type { Project } from "../../desktop/src/renderer/src/stores/board";

const existingProject: Project = {
  id: "proj_existing",
  slug: "existing",
  name: "Existing",
  kind: "folder",
  localPath: "projects/existing",
};

function context(overrides: Partial<AddProjectSubmitContext<Project>> = {}): AddProjectSubmitContext<Project> {
  return {
    getProjects: () => [existingProject],
    createProject: vi.fn(async () => null),
    cloneProject: vi.fn(async () => ({ ok: false as const, message: "unused" })),
    createFolder: vi.fn(async () => ({ ok: false as const, message: "unused" })),
    selectProject: vi.fn(async () => undefined),
    loadProjects: vi.fn(async () => true),
    openProject: vi.fn(),
    isCurrent: () => true,
    setError: vi.fn(),
    close: vi.fn(),
    onCreatedProject: vi.fn(),
    ...overrides,
  };
}

describe("add-project sharing handoff", () => {
  it("awaits the optional Chat move before closing the existing Project dialog", async () => {
    let finish!: () => void;
    const ctx=context({onProjectReady:vi.fn(()=>new Promise<void>(resolve=>{finish=resolve}))});
    const submission=openExistingProject(ctx,existingProject.slug);
    await Promise.resolve();
    expect(ctx.onProjectReady).toHaveBeenCalledWith(existingProject);
    expect(ctx.close).not.toHaveBeenCalled();
    finish();
    await submission;
    expect(ctx.close).toHaveBeenCalledOnce();
    expect(ctx.openProject).toHaveBeenCalledWith(existingProject);
  });

  it("runs completion navigation after the normal Project tab is opened",async()=>{
    const complete=vi.fn();
    const ctx=context({onProjectReady:vi.fn(async()=>complete)});
    await openExistingProject(ctx,existingProject.slug);
    expect(complete).toHaveBeenCalledOnce();
    expect(vi.mocked(ctx.openProject).mock.invocationCallOrder[0]).toBeLessThan(complete.mock.invocationCallOrder[0]!);
  });

  it("preserves the canonical project ID returned by clone creation", async () => {
    const api = {
      post: vi.fn(async () => ({
        project: { id: "proj_clone", slug: "clone", name: "Clone", kind: "github" },
      })),
    } as unknown as ApiClient;

    const result = await cloneProject({
      api,
      url: "https://github.com/matrix-os/clone",
      clientRequestId: "req_clone",
    });

    expect(result).toMatchObject({ ok: true, project: { id: "proj_clone", slug: "clone" } });
  });

  it("opens a successful GitHub import in the same project home used for setup", async () => {
    const project: Project = { id: "proj_clone", slug: "clone", name: "Clone", kind: "github" };
    const api = { post: vi.fn(async () => ({ project })) } as unknown as ApiClient;
    const selectProject = vi.fn(async () => undefined);
    useBoard.setState({ projects: [project], selectProject, loadProjects: vi.fn(async () => true) });
    useTabs.setState({ tabs: [], activeTabId: null });
    const onCreatedProject = vi.fn();
    const ctx = createDesktopAddProjectContext({ api, isCurrent: () => true, setError: vi.fn(), close: vi.fn(), onCreatedProject });

    await submitClone(ctx, {
      url: "https://github.com/octocat/Hello-World",
      name: project.slug,
      displayName: project.name,
      clientRequestId: "req_clone",
    });

    expect(selectProject).toHaveBeenCalledExactlyOnceWith(api, project.slug);
    expect(useTabs.getState().tabs).toEqual([expect.objectContaining({ kind: "project", projectSlug: project.slug, title: project.name })]);
    expect(onCreatedProject).toHaveBeenCalledExactlyOnceWith(project);
  });

  it("does not treat opening an already connected project as project creation", async () => {
    const ctx = context();

    await openExistingProject(ctx, existingProject.slug);

    expect(ctx.onCreatedProject).not.toHaveBeenCalled();
  });

  it("hands a newly connected folder project to the opted-in sharing flow", async () => {
    const created: Project = {
      id: "proj_created",
      slug: "created",
      name: "Created",
      kind: "folder",
      localPath: "projects/created",
    };
    const ctx = context({
      getProjects: () => [],
      createProject: vi.fn(async () => created),
    });

    await submitExistingFolder(ctx, { name: created.name, path: created.localPath! });

    expect(ctx.onCreatedProject).toHaveBeenCalledWith(created);
  });
});
