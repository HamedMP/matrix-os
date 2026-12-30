import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

import {
  canChangeFile,
  computerFileRoute,
  isChatFileCode,
  isChatFileLink,
  isDocumentFileCode,
  locateFile,
  resolveChatFile,
  resolveDocumentLink,
} from "@/lib/computer-files";

import { canMutateBrowserEntry } from "../../../desktop/src/renderer/src/features/files/browser-entries";

const MATRIX = { kind: "project", projectId: "proj_matrix" };
const LAB_TREE = { kind: "worktree", projectId: "proj_lab", worktreeId: "wt_1" };

function chat({ projectId = null, runs = [], activities = [] }: { projectId?: string | null; runs?: unknown[]; activities?: unknown[] } = {}) {
  return {
    record: { projectId, chat: { id: "chat_1" } },
    runs,
    activities,
    messages: [{ id: "msg_1", runId: "run_1" }],
  } as unknown as CanonicalChatDetailResponse;
}

const run = (executionRoot?: unknown) => ({ id: "run_1", ...(executionRoot ? { executionRoot } : {}) });

/** A command an agent ran, with the folder it worked in as the gateway tells it. */
const command = (runId: string, folder: string) => ({ runId, type: "agent.activity", kind: "command", detail: `Working directory: ${folder}` });
const CHAT_FOLDER = "temporary/root-chat-workspaces/sess_7da7fd12-5975-48d6-83cf-cfc8badd310e";

describe("a file link in a chat", () => {
  it.each([
    ["/home/matrix/home/docs/plan.md", "docs/plan.md"],
    ["file:///home/matrix/home/docs/plan.md", "docs/plan.md"],
    ["~/docs/plan.md", "docs/plan.md"],
    ["/files/docs/plan.md", "docs/plan.md"],
    ["docs/plan.md", "docs/plan.md"],
    ["./docs/plan.md", "docs/plan.md"],
    ["docs/plan.md:42", "docs/plan.md"],
    ["docs/plan.md:42:7", "docs/plan.md"],
    ["docs/plan.md#L42", "docs/plan.md"],
    ["docs/plan.md#next-steps", "docs/plan.md"],
    ["docs/plan.md#100%", "docs/plan.md"],
    ["/home/matrix/home/My%20files/plan%20B.md", "My files/plan B.md"],
    ["docs/c%23/notes.md", "docs/c#/notes.md"],
    ["ENG%20files/docs/", "ENG files/docs"],
    ["/home/matrix/home/docs/", "docs"],
  ])("%s opens %s", (target, path) => {
    expect(isChatFileLink(target)).toBe(true);
    expect(resolveChatFile(target, chat(), "msg_1")).toEqual({ path });
  });

  it.each([
    "/etc/passwd",
    "file:///etc/passwd",
    "file://server/home/matrix/home/a.md",
    "/home/matrix/other/a.md",
    "/home/matrix/home/../../etc/passwd",
    "../secrets.md",
    "docs/../../secrets.md",
    "docs/%2e%2e/%2e%2e/secrets.md",
    "~/../root/.ssh/id_rsa",
    "javascript:alert(1)",
    "data:text/html,hi",
    "matrixos://auth?status=approved",
    "tel:42",
    "vscode://file/home/matrix/home/a.md",
    "https://example.com/a.md",
    "#next-steps",
    "%E0%A4%A",
    "",
    "/",
    "~/",
    "../",
    "/etc/",
    "file:///",
    "docs//",
    "javascript:alert(1)/",
    "https://example.com/docs/",
  ])("%s opens no file", (target) => {
    expect(isChatFileLink(target)).toBe(false);
    expect(resolveChatFile(target, chat(), "msg_1")).toBeNull();
  });

  it("is looked for in the project the reply was written in", () => {
    expect(resolveChatFile("src/app.ts", chat({ projectId: "proj_matrix", runs: [run(MATRIX)] }), "msg_1"))
      .toEqual({ path: "src/app.ts", projectId: "proj_matrix" });
  });

  it("is looked for in the worktree the reply was written in, also after the chat moved to another project", () => {
    expect(resolveChatFile("src/app.ts", chat({ projectId: "proj_matrix", runs: [run(LAB_TREE)] }), "msg_1"))
      .toEqual({ path: "src/app.ts", projectId: "proj_lab", worktreeId: "wt_1" });
  });

  it("is looked for in the chat's project when its run says nothing", () => {
    expect(resolveChatFile("src/app.ts", chat({ projectId: "proj_matrix", runs: [run()] }), "msg_1"))
      .toEqual({ path: "src/app.ts", projectId: "proj_matrix" });
  });

  it("goes to the home when it says so, whatever the project", () => {
    expect(resolveChatFile("~/notes.md", chat({ projectId: "proj_matrix", runs: [run(MATRIX)] }), "msg_1"))
      .toEqual({ path: "notes.md" });
    expect(resolveChatFile("~/notes.md", null, "msg_1")).toEqual({ path: "notes.md" });
  });

  describe("in a chat without a project", () => {
    it.each([`~/${CHAT_FOLDER}`, `/home/matrix/home/${CHAT_FOLDER}`, `~/${CHAT_FOLDER}/docs`])(
      "starts in the folder the computer made for the chat, told as %s", (folder) => {
        const detail = chat({ runs: [run()], activities: [command("run_1", folder)] });
        expect(resolveChatFile("docs/plan.md", detail, "msg_1")).toEqual({ path: `${CHAT_FOLDER}/docs/plan.md` });
        expect(resolveChatFile("~/docs/plan.md", detail, "msg_1")).toEqual({ path: "docs/plan.md" });
      });

    it("starts there too when its own run used no command", () => {
      const runs = [{ id: "run_0" }, run(), { id: "run_2" }];
      expect(resolveChatFile("docs/plan.md", chat({ runs, activities: [command("run_0", `~/${CHAT_FOLDER}`)] }), "msg_1"))
        .toEqual({ path: `${CHAT_FOLDER}/docs/plan.md` });
      expect(resolveChatFile("docs/plan.md", chat({ runs, activities: [command("run_2", `~/${CHAT_FOLDER}`)] }), "msg_1"))
        .toEqual({ path: `${CHAT_FOLDER}/docs/plan.md` });
    });

    it("prefers the folder of its own run, then of the nearest run before it", () => {
      const other = "temporary/root-chat-workspaces/sess_other";
      const runs = [{ id: "run_a" }, { id: "run_b" }, run(), { id: "run_2" }];
      const before = [command("run_a", `~/${other}`), command("run_b", `~/${CHAT_FOLDER}`), command("run_2", `~/${other}`)];
      expect(resolveChatFile("a.md", chat({ runs, activities: before }), "msg_1")).toEqual({ path: `${CHAT_FOLDER}/a.md` });
      expect(resolveChatFile("a.md", chat({ runs, activities: [...before, command("run_1", `~/${other}`)] }), "msg_1"))
        .toEqual({ path: `${other}/a.md` });
    });

    it.each(["~", "~/docs", "/tmp/root-chat-workspaces/sess_1", "~/temporary/root-chat-workspaces", "~/temporary/root-chat-workspaces/../../.ssh", "~/temporary/root-chat-workspaces/sess_1..", "~/projects/temporary/root-chat-workspaces/sess_1"])(
      "starts in the home when an agent worked in %s", (folder) => {
        expect(resolveChatFile("docs/plan.md", chat({ runs: [run()], activities: [command("run_1", folder)] }), "msg_1"))
          .toEqual({ path: "docs/plan.md" });
      });

    it("stays where it was written after the chat moved to a project", () => {
      const detail = chat({ projectId: "proj_matrix", runs: [run(), { id: "run_2", executionRoot: MATRIX }], activities: [command("run_1", `~/${CHAT_FOLDER}`)] });
      expect(resolveChatFile("docs/plan.md", detail, "msg_1")).toEqual({ path: `${CHAT_FOLDER}/docs/plan.md` });
    });

    it("does not lead a reply written in a project there", () => {
      const detail = chat({ projectId: "proj_matrix", runs: [{ id: "run_0" }, run(MATRIX)], activities: [command("run_0", `~/${CHAT_FOLDER}`)] });
      expect(resolveChatFile("src/app.ts", detail, "msg_1")).toEqual({ path: "src/app.ts", projectId: "proj_matrix" });
    });
  });

  it("opens nothing when where it was written is not known", () => {
    const agentRun = run({ kind: "bot_workspace", botId: "bot_abcdefgh" });
    expect(resolveChatFile("notes.md", null, "msg_1")).toBeNull();
    expect(resolveChatFile("notes.md", chat({ projectId: "proj_matrix", runs: [agentRun] }), "msg_1")).toBeNull();
  });
});

describe("a link inside a Markdown file", () => {
  const guide = { path: "docs/guides/setup.md" };

  it.each([
    ["install.md", "docs/guides/install.md"],
    ["./images/logo.png", "docs/guides/images/logo.png"],
    ["../plan.md#goals", "docs/plan.md"],
    ["../../README.md", "README.md"],
    ["~/notes.md", "notes.md"],
    ["/home/matrix/home/notes.md", "notes.md"],
  ])("%s opens %s", (target, path) => {
    expect(resolveDocumentLink(target, guide)).toEqual({ path });
  });

  it.each([
    "../../../etc/passwd",
    "../..%2f..%2fetc/passwd",
    "..//etc/passwd",
    "/etc/passwd",
    "../~/notes.md",
    "#goals",
    "..",
    "javascript:alert(1)",
    "https://example.com/a.md",
  ])("%s opens no file", (target) => {
    expect(resolveDocumentLink(target, guide)).toBeNull();
  });

  it("stays in the project of its file", () => {
    const readme = { path: "docs/README.md", projectId: "proj_lab", worktreeId: "wt_1" };
    expect(resolveDocumentLink("../src/app.ts", readme)).toEqual({ ...readme, path: "src/app.ts" });
    expect(resolveDocumentLink("../../src/app.ts", readme)).toBeNull();
    expect(resolveDocumentLink("~/notes.md", readme)).toEqual({ path: "notes.md" });
  });
});

describe("where a file is", () => {
  const projects = [
    { id: "proj_matrix", slug: "matrix", name: "Matrix", kind: "github" as const, localPath: "/home/matrix/home/projects/matrix/repo" },
    { id: "proj_lab", slug: "lab", name: "Lab", kind: "folder" as const, localPath: "/srv/lab" },
    { id: "proj_old", slug: "old", name: "Old", kind: "scratch" as const },
  ];

  it("is the home for a file without a project", () => {
    expect(locateFile({ path: "notes.md" }, [])).toEqual({ kind: "home", path: "notes.md" });
  });

  it("is the home for a project kept in the home", () => {
    expect(locateFile({ path: "src/app.ts", projectId: "proj_matrix" }, projects))
      .toEqual({ kind: "home", path: "projects/matrix/repo/src/app.ts" });
  });

  it.each([
    ["proj_lab", "lab"],
    ["proj_old", "old"],
  ])("is the project itself for %s", (projectId, slug) => {
    expect(locateFile({ path: "a.md", projectId }, projects)).toEqual({ kind: "project", projectId: slug, path: "a.md" });
  });

  it("is the worktree for a file written in one", () => {
    expect(locateFile({ path: "a.md", projectId: "proj_matrix", worktreeId: "wt_1" }, projects))
      .toEqual({ kind: "project", projectId: "matrix", worktreeId: "wt_1", path: "a.md" });
  });

  it("is unknown for a project that is not there", () => {
    expect(locateFile({ path: "a.md", projectId: "proj_gone" }, projects)).toBeNull();
  });
});

it("follows code in a Markdown file only when it names the home", () => {
  expect(isDocumentFileCode("~/docs/plan.md")).toBe(true);
  expect(isDocumentFileCode("src/app.ts")).toBe(false);
});

describe("code that names a file", () => {
  it.each(["docs/plan.md", "~/notes.md", "/home/matrix/home/a.ts", "./src/app.ts:42", "src/app.ts:42:7"])(
    "%s is a file", (code) => expect(isChatFileCode(code)).toBe(true),
  );

  it.each(["plan.md", "docs/", "origin/main", "npm run a/b.js", "a / b.md", "https://example.com/a.md", "/etc/hosts.conf"])(
    "%s is only code", (code) => expect(isChatFileCode(code)).toBe(false),
  );
});

it("opens a file's screen under its own name", () => {
  expect(computerFileRoute({ path: "docs/plan.md" })).toEqual({
    pathname: "/file-browser/file",
    params: { name: "plan.md", path: "docs/plan.md" },
  });
  expect(computerFileRoute({ path: "a.md", projectId: "proj_lab", worktreeId: "wt_1" }).params)
    .toEqual({ name: "a.md", path: "a.md", projectId: "proj_lab", worktreeId: "wt_1" });
});

describe("canChangeFile", () => {
  it.each([
    "plan.md", "docs/plan.md", "data/my-app/list.json", "projects/site", "docs/system/notes.md", "docs/.env", "Agents", "system.md",
  ])("allows %s", (path) => {
    expect(canChangeFile(path)).toBe(true);
    expect(canMutateBrowserEntry(path)).toBe(true);
  });

  it.each([
    "", "system", "system/theme.json", "agents/one.md", ".env", ".trash/x", "data", "data/browser-profiles/a", "data/app-gallery-staging",
    "data/app-gallery-staging/a", "docs\\plan.md", "docs//plan.md", "docs/a\nb.md",
  ])("does not allow %j, like Desktop", (path) => {
    expect(canChangeFile(path)).toBe(false);
    expect(canMutateBrowserEntry(path)).toBe(false);
  });
});
