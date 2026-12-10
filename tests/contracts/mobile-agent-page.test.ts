import { describe, expect, it } from "vitest";

import {
  agentPageHeader,
  agentPageRows,
  mentionRow,
  MobileAgentPageSchema,
  MobileMentionTargetSchema,
  pageSendRequest,
} from "../../packages/contracts/src/mobile.js";

const ref = (lineageId: string, label: string, harness: string | null = "codex") => ({ lineageId, label, harness });
const base = (id: string) => ({ id, position: id, revision: 1, createdAt: "2026-12-09T12:00:00.000Z" });

const PAGE = MobileAgentPageSchema.parse({
  agent: ref("lin_broker", "ws9-d1-broker"),
  computerName: "build-server",
  location: "Studio v2 launch",
  parent: ref("lin_coord", "coordinator", "claude"),
  breadcrumbs: [ref("lin_goal", "Studio v2 launch", null), ref("lin_coord", "coordinator", "claude")],
  blocks: [
    { ...base("b-1"), kind: "message", author: "envelope", from: ref("lin_coord", "coordinator", "claude"), relation: "parent", headline: "brief", text: "Build D1: window leases and the risk classifier." },
    { ...base("b-2"), kind: "tool_call", name: "bash", verb: "Ran", summary: "tests", meta: "63 passed", state: "done" },
    { ...base("b-3"), kind: "child_agent", child: ref("lin_fix", "d1-fixtures"), state: "working", computerName: "build-server", summary: "214 fixtures" },
    { ...base("b-4"), kind: "result", resultKind: "summary", title: "Leases + classifier", body: "Per-window leases + risk classifier.", testRun: null, pr: null },
    { ...base("b-5"), kind: "future_kind", whatever: true },
  ],
  nextCursor: null,
  catchingUp: false,
});

describe("M17.6 agent page on a phone (Figma 3339:224371)", () => {
  it("heads the page with the parent to go back to, the agent and where it runs", () => {
    expect(agentPageHeader(PAGE)).toEqual({
      back: "coordinator",
      title: "ws9-d1-broker",
      subtitle: "codex · build-server · Studio v2 launch",
      breadcrumbs: "Studio v2 launch › coordinator › ws9-d1-broker",
    });
  });

  it("turns blocks into rows and skips kinds the phone does not know yet", () => {
    expect(agentPageRows(PAGE)).toEqual([
      { id: "b-1", type: "envelope", headline: "From coordinator · brief", text: "Build D1: window leases and the risk classifier." },
      { id: "b-2", type: "event", text: "Ran tests", meta: "63 passed", state: "done" },
      { id: "b-3", type: "child", lineageId: "lin_fix", label: "d1-fixtures", detail: "codex · build-server", summary: "214 fixtures", state: "working" },
      { id: "b-4", type: "result", kind: "Summary", title: "Leases + classifier", body: "Per-window leases + risk classifier.", blockId: "b-4" },
    ]);
  });

  it("lists mention targets and builds the send request with the picked refs", () => {
    const target = MobileMentionTargetSchema.parse({ kind: "agent", lineageId: "lin_d2", blockId: null, label: "ws9-d2-runs", detail: "claude · needs you", archived: false });
    expect(mentionRow(target)).toEqual({ label: "ws9-d2-runs", detail: "claude · needs you", insert: "@ws9-d2-runs" });
    expect(pageSendRequest("lin_broker", "Compare with @ws9-d2-runs", [target], "11111111-1111-4111-8111-111111111111")).toEqual({
      lineageId: "lin_broker", text: "Compare with @ws9-d2-runs", refs: [{ lineageId: "lin_d2", blockId: null }], clientRequestId: "11111111-1111-4111-8111-111111111111",
    });
  });
});
