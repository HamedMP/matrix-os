import { describe, expect, it, vi } from "vitest";

vi.mock("@/platform/client", () => ({ currentBearer: async () => "token", useClient: () => null }));
vi.mock("@/platform/notifications", () => ({ notify: () => undefined }));

const { gatewayUrl, safeAttachmentName } = await import("./api");
const { admitFiles, attachmentKind, MAX_ATTACHMENTS } = await import("./attachments");
const { approvalPresentation, parseUnifiedDiff } = await import("./transcript");
const { changedFiles } = await import("./ChangesPanel");
const { masterTabTitle, ensureMasterTabFirst, isMasterTab } = await import("./master");
const { useWorkspace } = await import("@/platform/workspace");
const { seesItems } = await import("./LiveChat");

// Fault: a second computer's gateway path carries `?runtime=<slot>`; appending "/api/chats" after it
// sent every chat call for that computer to the wrong place (the QA Laptop showed no chats).
describe("gatewayUrl", () => {
  it("joins the primary computer's empty root", () => {
    expect(gatewayUrl("", "/api/chats?limit=1")).toBe("/api/chats?limit=1");
  });
  it("merges a routed computer's query with the API query", () => {
    expect(gatewayUrl("/vm/studio-qa?runtime=owned-9a7e0001", "/api/chats?limit=1")).toBe("/vm/studio-qa/api/chats?limit=1&runtime=owned-9a7e0001");
    expect(gatewayUrl("/vm/studio-qa", "/api/workspace/projects")).toBe("/vm/studio-qa/api/workspace/projects");
  });
});

describe("attachments", () => {
  it("never lets a file name reach the path with separators or control characters", () => {
    expect(safeAttachmentName("../../etc/passwd")).toEqual({ label: "../../etc/passwd", pathName: "etc_passwd" });
    expect(safeAttachmentName("a\u0000b c.png").pathName).toBe("ab_c.png");
    expect(safeAttachmentName("   ").label).toBe("Attachment");
  });

  it("sends images as images only to harnesses that take them", () => {
    expect(attachmentKind("image/png", ["file", "image"])).toBe("image");
    expect(attachmentKind("image/png", ["file", "structured_ref"])).toBe("file");
    expect(attachmentKind("text/plain", ["structured_ref"])).toBeNull();
  });

  it("refuses files over 10 MB and past the per-message count", () => {
    const file = (size: number) => ({ size, name: "f", type: "text/plain" }) as File;
    const result = admitFiles([file(10), file(11 * 1024 * 1024), file(10)], MAX_ATTACHMENTS - 1);
    expect(result.admitted).toHaveLength(1);
    expect(result.tooBig).toBe(1);
    expect(result.overCount).toBe(1);
  });
});

// 3b.4: a file change that carries a unified diff becomes a diff card with real line numbers.
describe("parseUnifiedDiff", () => {
  const diff = [
    "--- a/packages/gateway/src/terminal/reconnect.ts",
    "+++ b/packages/gateway/src/terminal/reconnect.ts",
    "@@ -41,4 +41,5 @@",
    " const socket = connect(url);",
    "-setTimeout(reconnect, 2000);",
    "+const timer = deps.timer ?? setTimeout;",
    "+socket.once(\"close\", () => timer(reconnect, 2000));",
    " return socket;",
  ].join("\n");

  it("reads path, counts and numbered lines", () => {
    const parsed = parseUnifiedDiff("d1", diff);
    expect(parsed).toMatchObject({ path: "packages/gateway/src/terminal/reconnect.ts", adds: 2, dels: 1 });
    expect(parsed!.lines.map((line) => [line.kind, line.number])).toEqual([["context", 41], ["del", 42], ["add", 42], ["add", 43], ["context", 44]]);
  });

  it("ignores details that are not diffs", () => {
    expect(parseUnifiedDiff("d2", "Edited reconnect.ts")).toBeNull();
    expect(parseUnifiedDiff("d3", undefined)).toBeNull();
  });
});

// 3b.4: live OpenCode asked "Run a command · “echo hi”" with a generic "waiting" line in the box.
describe("approvalPresentation", () => {
  it("puts the command in the box and names the harness", () => {
    expect(approvalPresentation("Run a command · “echo approval-check”", "The agent is waiting for your decision.", "opencode"))
      .toEqual({ title: "opencode wants to run a command", command: "echo approval-check" });
  });
  it("keeps other requests' own copy", () => {
    expect(approvalPresentation("Allow web_fetch?", "Server x\nTool y", "claude")).toEqual({ title: "Allow web_fetch?", command: "Server x\nTool y" });
    expect(approvalPresentation("Edit reconnect.ts", "The agent is waiting for your decision.", "codex")).toEqual({ title: "codex needs your OK", command: "Edit reconnect.ts" });
  });
});

describe("changedFiles", () => {
  it("is empty for a chat with no runs", () => {
    expect(changedFiles({ runs: [], activities: [] })).toEqual([]);
  });
});

// 5.1: the master chat is the first tab of every window and its title names the scope.
describe("master chat tab", () => {
  it("titles each scope", () => {
    expect(masterTabTitle("global")).toBe("Matrix · global");
    expect(masterTabTitle("computer:primary", { computer: "Main computer" })).toBe("Matrix · Main computer");
    expect(masterTabTitle("project:proj_1", { project: "matrix-os" })).toBe("Matrix · matrix-os");
  });

  it("adds the master tab first, and moves an existing one to the front without duplicating it", () => {
    useWorkspace.setState({ tabs: [{ id: "t1", kind: "terminal", title: "zsh", computer: "primary", params: {} }], activeTabId: "t1" });
    ensureMasterTabFirst();
    let tabs = useWorkspace.getState().tabs;
    expect(tabs.map((tab) => tab.id)).toEqual(["chat-master", "t1"]);
    expect(useWorkspace.getState().activeTabId).toBe("t1");
    useWorkspace.setState({ tabs: [tabs[1]!, tabs[0]!] });
    ensureMasterTabFirst();
    tabs = useWorkspace.getState().tabs;
    expect(tabs.map((tab) => tab.id)).toEqual(["chat-master", "t1"]);
    expect(tabs.filter(isMasterTab)).toHaveLength(1);
  });

  it("opens on the master chat when nothing else is open", () => {
    useWorkspace.setState({ tabs: [], activeTabId: null });
    ensureMasterTabFirst();
    expect(useWorkspace.getState().activeTabId).toBe("chat-master");
  });

  it("says what the scope sees", () => {
    expect(seesItems("global", 3, 4)).toEqual(["3 computers", "4 projects"]);
    expect(seesItems("global", 1, 0)).toEqual(["1 computer"]);
  });
});
