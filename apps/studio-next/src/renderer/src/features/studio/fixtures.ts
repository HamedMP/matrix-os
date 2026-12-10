import { MessageSquare, Terminal } from "lucide-react";
import type { SessionRow, ShellContext } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma`): the sessions drawn in Figma 3b.13.
 * Live rows come from the terminals and chat features; this only exists for pixel checks.
 */
const open = (title: string, kind: "terminal" | "chat", computer: string | null) => (ctx: ShellContext) => {
  const status = FIXTURE_ROWS.find((row) => row.title === title)?.status;
  ctx.openTab({ id: `fixture-${title}`, kind, title, computer, ...(status ? { status } : {}), params: { fixture: true } });
};

const m = { id: "matrix-os", name: "matrix-os", letter: "m", meta: "main" };
const k = { id: "kiki", name: "kiki", letter: "k", meta: "main" };
const docs = { id: "matrix-os-site-docs", name: "matrix-os-site", letter: "s", meta: "docs" };
const deploy = { id: "matrix-os-site-deploy", name: "matrix-os-site", letter: "s", meta: "deploy" };

const ROWS: SessionRow[] = [
  { id: "fix-ci", computer: "primary", project: m, icon: Terminal, title: "fix-ci · claude", status: "working", meta: "2m", open: open("fix-ci · claude", "terminal", "primary") },
  { id: "ux-pass", computer: "primary", project: m, icon: Terminal, title: "ux-pass · codex", status: "needs-you", meta: "Needs you", metaTone: "needs-you", open: open("ux-pass · codex", "terminal", "primary") },
  { id: "flaky", computer: "primary", project: m, icon: MessageSquare, title: "Flaky reconnect test", status: "done", meta: "Done", open: open("Flaky reconnect test", "chat", "primary") },
  { id: "dev", computer: "primary", project: m, icon: Terminal, title: "dev server", status: "idle", meta: "1h", open: open("dev server", "terminal", "primary") },
  { id: "landing", computer: "primary", project: k, icon: MessageSquare, title: "Landing copy", status: "idle", meta: "1h", open: open("Landing copy", "chat", "primary") },
  { id: "docs-sync", computer: "this-mac", project: docs, icon: Terminal, title: "docs-sync · opencode", status: "working", meta: "2m", open: open("docs-sync · opencode", "terminal", "this-mac") },
  { id: "deploy-check", computer: "build-server", project: deploy, icon: Terminal, title: "deploy-check · claude", status: "failed", meta: "exit 1", metaTone: "failed", open: open("deploy-check · claude", "terminal", "build-server") },
  { id: "api-soak", computer: "build-server", project: deploy, icon: Terminal, title: "api-soak · shell", status: "idle", meta: "1h", open: open("api-soak · shell", "terminal", "build-server") },
  { id: "plan", computer: null, icon: MessageSquare, title: "Plan my week", status: "idle", meta: "1h", open: open("Plan my week", "chat", null) },
  { id: "osc", computer: null, icon: MessageSquare, title: "Research: OSC status codes", status: "done", meta: "Done", open: open("Research: OSC status codes", "chat", null) },
];

type ChatFixture = "streaming" | "approval" | "error" | "master";
/**
 * The row of the chat a frame shows follows that frame (`?chat=`): 3b.3 / 5.1 Flaky working "2m",
 * 3b.4 Flaky "Needs you", 3b.5 Landing copy "exit 1". Without it, the 3b.13 rows.
 */
const CHAT_ROWS: Record<ChatFixture, Partial<Record<string, Pick<SessionRow, "status" | "meta" | "metaTone">>>> = {
  streaming: { flaky: { status: "working", meta: "2m" } },
  master: { flaky: { status: "working", meta: "2m" } },
  approval: { flaky: { status: "needs-you", meta: "Needs you", metaTone: "needs-you" } },
  error: { landing: { status: "failed", meta: "exit 1", metaTone: "failed" } },
};

export function fixtureRows(chat: string | null): SessionRow[] {
  const overrides = chat && chat in CHAT_ROWS ? CHAT_ROWS[chat as ChatFixture] : {};
  return ROWS.map((row) => {
    const override = overrides[row.id];
    return override ? { ...row, ...override } : row;
  });
}

const FIXTURE_ROWS = typeof location === "undefined" ? ROWS : fixtureRows(new URLSearchParams(location.search).get("chat"));

export function useFixtureRows(): readonly SessionRow[] {
  return fixtureActive("figma") ? FIXTURE_ROWS : [];
}

/** Status items Figma draws that have no live source yet (branch, ports, spend). Fixture only. */
export const FIXTURE_STATUS = { branch: "fix-ci", ports: "2 ports", spend: "$41 today", working: 4, needsYou: 2, running: 10 } as const;
