import type { TreeChat, TreeComputer } from "../model/session-tree.js";

/** Fixture fleet from Figma 3b.1 Studio home `3035:1000` (also used by tests and e2e fixtures). */
export const FIXTURE_COMPUTERS: readonly TreeComputer[] = [
  {
    id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
    projects: [
      { id: "matrix-os", name: "matrix-os", meta: "main", sessions: [
        { id: "fix-ci", title: "fix-ci · claude", kind: "terminal", status: "working", meta: "2m" },
        { id: "ux-pass", title: "ux-pass · codex", kind: "terminal", status: "needs-you", meta: "Needs you" },
        { id: "flaky", title: "Flaky reconnect test", kind: "chat", status: "done", meta: "Done" },
        { id: "dev", title: "dev server", kind: "terminal", status: "idle", meta: "1h" },
      ] },
      { id: "kiki", name: "kiki", meta: "main", sessions: [{ id: "landing", title: "Landing copy", kind: "chat", status: "idle", meta: "1h" }] },
    ],
  },
  { id: "local", label: "This computer", kind: "local", connection: "connected", meta: "local", projects: [
    { id: "site", name: "matrix-os-site", meta: "docs", sessions: [{ id: "docs-sync", title: "docs-sync · opencode", kind: "terminal", status: "working", meta: "2m" }] },
  ] },
  { id: "ssh:build-server", label: "build-server", kind: "ssh", connection: "connected", meta: "ssh", projects: [
    { id: "site-deploy", name: "matrix-os-site", meta: "deploy", sessions: [
      { id: "deploy-check", title: "deploy-check · claude", kind: "terminal", status: "failed", meta: "exit 1" },
      { id: "api-soak", title: "api-soak · shell", kind: "terminal", status: "idle", meta: "1h" },
    ] },
  ] },
  { id: "computer:kiki-staging", label: "kiki-staging", kind: "matrix", connection: "reconnecting", meta: "retry 3", projects: [] },
  { id: "computer:old-laptop", label: "old-laptop", kind: "owned", connection: "offline", meta: "3d ago", stale: true, projects: [] },
];

export const FIXTURE_CHATS: readonly TreeChat[] = [
  { id: "plan-week", title: "Plan my week", status: "idle", meta: "1h" },
  { id: "osc", title: "Research: OSC status", status: "done", meta: "Done" },
];

export function manyComputers(n: number): TreeComputer[] {
  return Array.from({ length: n }, (_, i) => ({ id: `computer:worker-${i}`, label: `worker-${i}`, kind: "matrix" as const, connection: "connected" as const, projects: [] }));
}
