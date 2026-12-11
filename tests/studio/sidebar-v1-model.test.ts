import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { type SidebarComputerSource, type SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey } from "../../packages/ui/src/studio/model/sidebar-v1";

const A = "computer:main";
const B = "computer:build";
const PROJECT = "shared-project-slug";
const workspace = { id: "my-space", name: "Factory" };
const laptop: SidebarComputerSource = {
  id: A, label: "Main", kind: "local", connection: "connected",
  spaces: [workspace, { id: "other-space", name: "Factory" }],
  projects: [{ id: PROJECT, name: "Same project", folder: "same" }],
  terminals: [
    { id: "parent", title: "Coordinator", status: "working", foregroundAgent: "claude", spaceId: "other-space", projectId: PROJECT },
    { id: "worker", title: "Worker", status: "needs-you", foregroundAgent: "codex", parentTerminalId: "parent", spaceId: workspace.id },
    { id: "tab-a", title: "Native A", status: "idle", herdrSession: "core", herdrSpaceId: "space-a", herdrSpace: "Factory" },
  ],
};
const server: SidebarComputerSource = {
  id: B, label: "Build", kind: "ssh", connection: "offline",
  projects: [{ id: PROJECT, name: "Same project", folder: "same" }],
  spaces: [workspace],
  terminals: [
    { id: "shell", title: "Remote shell", status: "idle", spaceId: workspace.id, projectId: PROJECT },
    { id: "tab-b", title: "Native B", status: "idle", herdrSession: "core", herdrSpaceId: "space-a", herdrSpace: "Factory" },
  ],
};
const sources: SidebarSources = {
  computers: [laptop, server], now: Date.parse("2026-12-11T12:00:00Z"),
  chats: [{ id: "canonical-chat", title: "Plan", status: "working", computerId: B, projectId: PROJECT }],
};
const space = { kind: "space", id: "user:my-space", computerId: A } as const;

describe("V1 two-pane scope model", () => {
  it("uses one selection and pin identity across appearances, while equal names and raw Herdr IDs stay separate", () => {
    const model = buildStudioSidebarV1({ ...DEFAULT_SIDEBAR_CONFIG, pins: [{ kind: "space", id: space.id }, { kind: "space", id: space.id }] }, sources, space);
    expect(model.sections.map(({ id }) => id)).toEqual(["pinned", "computers", "projects"]);
    const pinned = model.sections[0]!.rows;
    const computers = model.sections[1]!.rows;
    const copies = [pinned[0], ...computers.flatMap((entry) => entry.children ?? []).filter((entry) => entry.scope.id === space.id)];
    expect(copies).toHaveLength(3);
    expect(new Set(copies.map((entry) => entry?.key)).size).toBe(3);
    expect(copies.map((entry) => studioSidebarV1ScopeKey(entry!.scope))).toEqual(Array(3).fill(studioSidebarV1ScopeKey(space)));
    const derived = computers.flatMap((entry) => entry.children ?? []).filter((entry) => entry.scope.kind === "space" && entry.scope.id.startsWith("herdr:"));
    expect(derived).toHaveLength(2);
    expect(new Set(derived.map((entry) => studioSidebarV1ScopeKey(entry.scope))).size).toBe(2);
    expect(computers.flatMap((entry) => entry.children ?? []).some((entry) => entry.scope.id === "user:other-space" && !entry.pinned)).toBe(true);
  });

  it("promotes a matching child when its parent is outside the Space and keeps it nested in All", () => {
    const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, space);
    expect(model.label).toBe("Factory");
    expect(model.count).toBe(1);
    expect(model.rows).toMatchObject([
      { type: "session", depth: 0, computerId: A, session: { id: "worker", title: "Worker" } },
    ]);
    const all = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, STUDIO_SIDEBAR_ALL);
    expect(all.rows.filter((row) => row.type === "session" && row.session.id === "worker")).toMatchObject([{ depth: 1 }]);
    expect(all.rows).toContainEqual(expect.objectContaining({ type: "chat", chat: expect.objectContaining({ id: "canonical-chat" }) }));
  });

  it("treats registered project slugs on different computers as separate scopes until canonical checkout identity arrives", () => {
    const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, { kind: "project", id: PROJECT, computerId: B });
    const projectRows = model.sections.find((section) => section.id === "projects")!.rows;
    expect(projectRows).toHaveLength(2);
    expect(new Set(projectRows.map((entry) => studioSidebarV1ScopeKey(entry.scope))).size).toBe(2);
    expect(model.rows).toMatchObject([{ type: "chat", chat: { id: "canonical-chat" } }]);
  });
});

it("keeps detected agents and Chats in the selected lower pane and every terminal above it", () => {
  const providers = ["claude", "codex", "antigravity", "opencode", "pi"];
  const padding = [
    { id: "t8", title: "Claude in a shell", foregroundAgent: null, agent: "claude", process: "zsh", status: "idle" as const },
    { id: "t9", title: "Saved Codex launch", agent: "codex", agentSessionTitle: "Codex review", status: "working" as const },
  ];
  const computer = { ...laptop, terminals: [
    ...providers.map((provider, i) => ({ id: `agent-${i}`, title: provider, status: "working" as const, foregroundAgent: provider, spaceId: workspace.id })),
    ...padding.map((terminal) => ({ ...terminal, spaceId: workspace.id })),
  ] };
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
    computers: [computer], now: 0,
    chats: [{ id: "chat-a", title: "Release Chat", status: "needs-you", computerId: A, spaceIds: [workspace.id] }],
  }, space);
  expect(model.count).toBe(6);
  expect(model.rows.filter((row) => row.type === "session").map(({ session }) => session.agent)).toEqual(providers);
  expect(model.rows[0]).toMatchObject({ type: "chat", chat: { id: "chat-a" } });
  const upper = model.sections.find(({ id }) => id === "computers")!.rows.find(({ scope }) => scope.id === A)!;
  expect(upper.children?.find(({ scope }) => scope.id === space.id)?.tabs).toHaveLength(7);
});

it("reads persisted owner pins, including an empty Space, and ignores a retired config pin", () => {
  const config = { ...DEFAULT_SIDEBAR_CONFIG, pins: [{ kind: "space" as const, id: "user:my-space" }] };
  const ownerSources = { ...sources, ownerSpaces: { spaces: [
    { ...workspace, pinned: false },
    { id: "empty", name: "Empty Space", pinned: true },
  ] } };
  const model = buildStudioSidebarV1(config, ownerSources, space);
  expect(model.sections.find(({ id }) => id === "pinned")?.rows).toMatchObject([
    { scope: { kind: "space", id: "user:empty" }, label: "Empty Space", pinned: true },
  ]);
  const occurrences = model.sections.find(({ id }) => id === "computers")?.rows.flatMap((row) => row.children ?? []);
  expect(occurrences?.filter((row) => row.scope.id === space.id).map((row) => row.pinned)).toEqual([false, false]);
});

it("keeps exact terminal tabs under their verified Space and rolls up the most urgent tab", () => {
  const first = { workspaceId: "native-space", workspaceName: "Ship room", tabId: "tab-build", tabName: "Release build" };
  const second = { ...first, tabId: "tab-watch", tabName: "Release watch" };
  const computers = [laptop, server].map((computer, index) => ({
    ...computer,
    terminals: [
      { id: index ? "ci/t1" : "t1", title: "Home", status: "working" as const, workspaceTab: first },
      { id: index ? "ci/t2" : "t2", title: "Home", status: "needs-you" as const, workspaceTab: second },
      { id: index ? "ci/t4" : "t4", title: "Home", status: "idle" as const, workspaceTab: second },
      { id: index ? "ci/t3" : "t3", title: "Unassigned shell", status: "idle" as const },
      { id: index ? "ci/t5" : "t5", title: "Unassigned agent", status: "working" as const, foregroundAgent: "codex" },
    ],
  }));
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, { computers, now: 0 }, STUDIO_SIDEBAR_ALL);
  const rows = model.sections.find(({ id }) => id === "computers")!.rows;
  const local = rows.find(({ scope }) => scope.id === A)!;
  const ssh = rows.find(({ scope }) => scope.id === B)!;
  const localSpace = local.children!.find(({ label }) => label === "Ship room")!;
  const sshSpace = ssh.children!.find(({ label }) => label === "Ship room")!;
  expect(localSpace.scope.id).not.toBe(sshSpace.scope.id);
  expect(localSpace.status).toBe("needs-you");
  expect(localSpace.tabs).toMatchObject([
    { label: "Release build", rows: [{ computerId: A, session: { id: "t1" } }] },
    { label: "Release watch", rows: [{ computerId: A, session: { id: "t2" } }, { computerId: A, session: { id: "t4" } }] },
  ]);
  expect(sshSpace.tabs).toMatchObject([
    { label: "Release build", rows: [{ computerId: B, session: { id: "ci/t1" } }] },
    { label: "Release watch", rows: [{ computerId: B, session: { id: "ci/t2" } }, { computerId: B, session: { id: "ci/t4" } }] },
  ]);
  expect(local.tabs).toBeUndefined();
  expect(ssh.tabs).toBeUndefined();
  expect(ssh.children?.every(({ scope }) => scope.kind === "space")).toBe(true);
  const sshUnsorted = ssh.children!.find(({ label }) => label === "Unsorted")!;
  const localUnsorted = local.children!.find(({ label }) => label === "Unsorted")!;
  expect(studioSidebarV1ScopeKey(sshUnsorted.scope)).not.toBe(studioSidebarV1ScopeKey(localUnsorted.scope));
  expect(sshUnsorted.tabs).toMatchObject([
    { label: "Unassigned shell", rows: [{ computerId: B, session: { id: "ci/t3" } }] },
    { label: "Unassigned agent", rows: [{ computerId: B, session: { id: "ci/t5" } }] },
  ]);
  const selected = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, { computers, now: 0 }, sshUnsorted.scope);
  expect(selected).toMatchObject({ label: "Unsorted", count: 1, rows: [
    { type: "session", computerId: B, session: { id: "ci/t5" } },
  ] });
  expect(selected.terminalRows.map((row) => row.type === "session" ? row.session.id : row.key)).toEqual(["ci/t5", "ci/t3"]);
});

it("rolls up a member Chat on its exact computer and in the pinned owner Space", () => {
  const idle = { ...server, terminals: [{ id: "ci/t1", title: "Shell", spaceId: workspace.id, status: "idle" as const }] };
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
    computers: [idle], now: 0, ownerSpaces: { spaces: [{ ...workspace, pinned: true }] },
    chats: [{ id: "blocked", title: "Approval", computerId: B, status: "needs-you", spaceIds: [workspace.id] }],
  }, STUDIO_SIDEBAR_ALL);
  expect(model.sections.find(({ id }) => id === "pinned")?.rows[0]?.status).toBe("needs-you");
  const serverRow = model.sections.find(({ id }) => id === "computers")?.rows.find(({ scope }) => scope.id === B);
  expect(serverRow?.children?.find(({ scope }) => scope.id === space.id)?.status).toBe("needs-you");
});

it("places owner Spaces from exact computer binding and memberships rather than legacy computer spaces", () => {
  const local = { kind: "native" as const, deviceId: "device", sshHost: null };
  const remote = { kind: "native" as const, deviceId: "device", sshHost: "build" };
  const ownerSources = {
    ...sources,
    computers: [laptop, server].map((computer) => ({ ...computer, spaces: undefined })),
    ownerSpaces: {
      computers: { [A]: local, [B]: remote },
      spaces: [
        { ...workspace, pinned: false, placement: { kind: "all" as const } },
        { id: "bound", name: "Bound empty", pinned: false, placement: { kind: "computer" as const, computer: remote } },
        { id: "empty", name: "Ready to organize", pinned: false, placement: { kind: "all" as const } },
      ],
    },
  };
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, ownerSources, space);
  const rows = model.sections.find(({ id }) => id === "computers")?.rows;
  expect(rows?.find((row) => row.scope.id === A)?.children?.map((row) => row.scope.id)).toContain("user:my-space");
  expect(rows?.find((row) => row.scope.id === A)?.children?.map((row) => row.scope.id)).not.toContain("user:bound");
  expect(rows?.find((row) => row.scope.id === B)?.children?.map((row) => row.scope.id)).toEqual(expect.arrayContaining(["user:my-space", "user:bound"]));
  expect(rows?.find((row) => row.scope.id === "user:empty")?.scope).toEqual({ kind: "space", id: "user:empty" });
  const missing = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
    ...ownerSources, computers: ownerSources.computers.filter((computer) => computer.id !== B),
  }, { kind: "space", id: "user:bound" });
  const bound = missing.sections.find(({ id }) => id === "computers")?.rows.find((row) => row.scope.id === "user:bound");
  expect(bound).toMatchObject({
    label: "Bound empty", unavailable: true,
    scope: { kind: "space", id: "user:bound", boundComputer: remote },
  });
  const restored = rows?.find((row) => row.scope.id === B)?.children?.find((row) => row.scope.id === "user:bound");
  expect(restored?.unavailable).toBeUndefined();
  expect(studioSidebarV1ScopeKey(restored!.scope)).toBe(studioSidebarV1ScopeKey(bound!.scope));
});
