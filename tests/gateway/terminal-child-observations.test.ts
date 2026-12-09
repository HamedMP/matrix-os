import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TerminalRef, TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import type { TerminalAgentStatusEntry } from "@matrix-os/terminal-runtime";
import { afterEach, expect, it, vi } from "vitest";
import { createTerminalAgents } from "../../packages/gateway/src/terminal-agent/agents.js";
import { createTerminalAgentRegistry } from "../../packages/gateway/src/terminal-agent/registry.js";
import { createTerminalAgentStatusSource } from "../../packages/gateway/src/terminal-agent/status-source.js";
import { createTerminalTemplates } from "../../packages/gateway/src/terminal-agent/templates.js";

const workspaceId = `tws_${"1".repeat(32)}`;
const ref = (digit: string): TerminalRef => ({ workspaceId, tabId: `tt_${digit.repeat(32)}` });
const parent = ref("1"), first = ref("2"), second = ref("3");
const incarnation = `ti_${"a".repeat(32)}`;
const sessionName = `matrix-w-${"1".repeat(32)}`;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "matrix-child-observations-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  let time = 1_000;
  const now = () => time;
  const advance = (ms: number) => { time += ms; };
  const registry = createTerminalAgentRegistry({ homePath: home });
  const tabs = [parent, first, second].map(child => ({
    id: child.tabId, workspaceId, name: "test", accessScope: "owner", status: "running", incarnation,
  } as TerminalTab));
  for (const child of [first, second]) await registry.upsert(child, record => ({ ...record, parent, incarnation }));
  const reports = new Map<string, TerminalAgentStatusEntry>();
  const report = (child: TerminalRef, status: TerminalAgentStatusEntry["status"]) =>
    reports.set(child.tabId, { ref: child, status, source: "reporter", reportedAt: new Date(now()).toISOString() });
  const status = createTerminalAgentStatusSource({ now, ttlMs: 0, runtime: { listAgentStatuses: async () => [...reports.values()] } });
  const onSleep = vi.fn<() => void>();
  const agents = createTerminalAgents({
    registry, status, templates: createTerminalTemplates({ homePath: home }), now,
    sleep: async ms => { advance(ms); onSleep(); },
    runtime: {
      listWorkspaces: async () => [{ id: workspaceId, tabs } as TerminalWorkspace],
      resolvePane: async caller => caller.sessionName === sessionName && caller.paneId === "2" ? first : null,
      ensureWorkspace: vi.fn(), createTab: vi.fn(), getSnapshot: vi.fn(), terminateTab: vi.fn(),
    },
    verbs: { send: vi.fn().mockResolvedValue({ sent: true, heldMs: 0 }) } as never,
  });
  const wait = (cursor?: string, timeoutMs = 0) => agents.waitChildren(parent, { mode: "any", cursor, timeoutMs });
  const baseline = async () => {
    const result = await wait();
    if (result.reason !== "timeout" || !result.cursor) throw new Error("Missing wait baseline");
    return result.cursor;
  };
  return { agents, tabs, status, report, advance, now, wait, baseline, onSleep };
}

it("returns a sibling completion in the same scan as an untyped progress report, even when the sibling resumes", async () => {
  const h = await fixture();
  h.report(first, "working");
  h.report(second, "working");
  const cursor = await h.baseline();
  await h.agents.reportToParent({ caller: { sessionName, paneId: "2" }, text: "halfway" });
  h.advance(5);
  h.report(second, "done");
  const result = await h.wait(cursor);
  h.report(second, "working");
  expect(result).toMatchObject({ reason: "changed", child: first, reported: true, cursor: expect.any(String),
    observations: [{ kind: "status", child: second, incarnation, status: "done", reportedAt: new Date(1005).toISOString(), interveningWork: true }] });
  if (result.reason !== "changed") throw new Error("Missing scan");
  expect(await h.wait(result.cursor)).toMatchObject({ reason: "timeout" });
});

it("retains intervening work when a blocked child works and reports an error inside one service wait", async () => {
  const h = await fixture();
  h.report(first, "blocked");
  h.onSleep.mockImplementationOnce(() => { h.report(first, "working"); })
    .mockImplementationOnce(() => { h.report(first, "error"); });
  expect(await h.wait(undefined, 4_000)).toMatchObject({ reason: "changed", observations: [
    { child: first, kind: "status", incarnation, status: "error", interveningWork: true, reportedAt: new Date(3000).toISOString() },
  ] });
});

it("ignores the old completion after the send grace expires and identifies the next fresh completion", async () => {
  const h = await fixture();
  h.report(first, "done");
  h.advance(1);
  h.status.noteSent!(first);
  const before = await h.baseline();
  h.advance(20_000);
  const quiet = await h.wait(before);
  expect(quiet.reason).toBe("timeout");
  if (quiet.reason !== "timeout") throw new Error("Old turn woke child wait");
  h.report(first, "done");
  expect(await h.wait(quiet.cursor)).toMatchObject({ reason: "changed", observations: [
    { kind: "status", child: first, status: "done", sentAt: 1001, reportedAt: new Date(21_001).toISOString() },
  ] });
});

it("reports the original child's exit when its tab id is reused, without assigning the replacement's report to it", async () => {
  const h = await fixture();
  h.report(first, "working");
  const cursor = await h.baseline();
  h.tabs[1]!.incarnation = `ti_${"b".repeat(32)}`;
  h.report(first, "done");
  expect(await h.wait(cursor)).toMatchObject({ reason: "changed", observations: [
    { kind: "exit", child: first, incarnation },
  ] });
});

it("retains both siblings' typed stops and the verified child's exit from one poll", async () => {
  const h = await fixture();
  h.report(first, "working");
  h.report(second, "working");
  const cursor = await h.baseline();
  h.advance(5);
  h.report(first, "done");
  h.tabs[1]!.status = "exited";
  h.report(second, "blocked");
  const result = await h.wait(cursor);
  expect(result.reason).toBe("changed");
  if (result.reason !== "changed") throw new Error("Missing scan");
  expect(result.observations).toHaveLength(3);
  expect(result.observations).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "status", child: first, status: "done", incarnation }),
    expect.objectContaining({ kind: "exit", child: first, incarnation }),
    expect.objectContaining({ kind: "status", child: second, status: "blocked", incarnation }),
  ]));
  expect(await h.wait(result.cursor)).toMatchObject({ reason: "timeout" });
});
