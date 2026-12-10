import type { SbItem, SidebarData } from "./model";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma`): the content drawn in Figma 95.16 `3593:438`
 * (factory with its agent tree and the gateway split, studio-v2, support; build-server with
 * deploy-check; This Mac). Only for pixel checks: real sessions always read the computers.
 */
const NOW = Date.parse("2026-12-10T12:00:00Z");
const MIN = 60_000;

const row = (key: string, patch: Partial<SbItem>): SbItem => ({
  key, kind: "terminal", computer: "primary", title: key, status: "idle", space: "primary:factory", project: "primary:mos",
  folder: "~/matrix-os", parent: null, activeAt: NOW - 2 * MIN, ...patch,
});

export const FIGMA_SIDEBAR_DATA: SidebarData = {
  now: NOW,
  computers: [
    { slot: "primary", label: "Main computer", kind: "cloud", health: "online" },
    { slot: "build-server", label: "build-server", kind: "ssh", health: "online" },
    { slot: "this-mac", label: "This Mac", kind: "this-mac", health: "online" },
  ],
  spaces: [
    { id: "primary:factory", computer: "primary", name: "factory", color: "yellow", repo: "matrix-os", behind: 242, local: false },
    { id: "primary:studio-v2", computer: "primary", name: "studio-v2", color: "blue", repo: "matrix-os", local: false },
    { id: "primary:support", computer: "primary", name: "support", color: "red", local: true },
    { id: "build-server:deploy", computer: "build-server", name: "deploy", color: "cyan", repo: "matrix-os-site", local: false },
  ],
  projects: [
    { id: "primary:mos", computer: "primary", name: "matrix-os", letter: "m", behind: 10 },
    { id: "primary:kiki", computer: "primary", name: "kiki", letter: "k" },
    { id: "build-server:site", computer: "build-server", name: "matrix-os-site", letter: "s" },
  ],
  items: [
    row("factory", { kind: "agent", agent: "claude", process: "claude", status: "working", meta: "6m", activeAt: NOW - 6 * MIN }),
    row("reviewer", { kind: "agent", agent: "codex", process: "codex", status: "working", parent: "factory" }),
    row("bun test", { process: "bun", status: "working", parent: "reviewer" }),
    row("ws9", { kind: "agent", agent: "claude", process: "claude", status: "needs-you", parent: "factory" }),
    row("matrix-os-2", { process: "zsh", parent: "factory" }),
    row("zsh", { process: "", folder: "~/matrix-os/packages/gateway" }),
    row("bun dev", { process: "bun", status: "working", folder: "~/matrix-os/packages/gateway" }),
    row("logs", { process: "tail", folder: "~/matrix-os/packages/gateway" }),
    row("matrix-os", { agent: "claude", process: "claude", status: "working" }),
    row("Plan launch week", { kind: "chat", status: "working", folder: null, project: null }),
    row("Research: OSC status", { kind: "chat", status: "done", folder: null, project: null }),
    row("web-qa", { kind: "agent", agent: "pi", process: "pi", status: "working", space: "primary:studio-v2" }),
    row("triage", { kind: "agent", agent: "claude", process: "claude", status: "needs-you", space: "primary:support", project: null }),
    row("mail-sync", { process: "zsh", status: "working", space: "primary:support", project: null }),
    row("landing", { kind: "chat", title: "Landing copy", project: "primary:kiki", space: "primary:support", folder: null }),
    row("deploy-check", { kind: "agent", agent: "claude", process: "claude", computer: "build-server", status: "needs-you", meta: "12m", space: "build-server:deploy", project: "build-server:site", folder: "~/matrix-os-site" }),
    row("vercel-deploy", { computer: "build-server", parent: "deploy-check", space: "build-server:deploy", project: "build-server:site", folder: "~/matrix-os-site" }),
    row("deploy", { computer: "build-server", status: "failed", meta: "exit 1", metaTone: "failed", parent: "deploy-check", space: "build-server:deploy", project: "build-server:site", folder: "~/matrix-os-site" }),
  ],
  splits: [{ key: "gateway", computer: "primary", title: "gateway", panes: ["zsh", "bun dev", "logs"] }],
};
