// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { canonicalChatPresentation } from "@desktop/renderer/src/features/chat/canonical-chat-presentation";
import { ConversationActivityGroup } from "../../desktop/src/renderer/src/components/conversation/activity";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

afterEach(cleanup);

// Fault: Figma 3b.3 tool rows show how long each step took ("0.1s", "12s"); Electron drops the step times.
it("shows each settled step's duration on Electron's work rows", () => {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = snapshot.runs[0]!;
  const base = { chatId: snapshot.chat.id, runId: run.id };
  const activities = [
    { ...base, id: "e1", sequence: 1, occurredAt: "2026-12-09T18:00:00.000Z", type: "tool.progress" as const, toolCallId: "t1", label: "Read", status: "running" as const },
    { ...base, id: "e2", sequence: 2, occurredAt: "2026-12-09T18:00:00.100Z", type: "tool.progress" as const, toolCallId: "t1", label: "Read", status: "completed" as const },
    { ...base, id: "e3", sequence: 3, occurredAt: "2026-12-09T18:00:01.000Z", type: "agent.activity" as const, activityId: "a1", kind: "command" as const, label: "Run command", status: "running" as const, preview: "bun test", previewKind: "command" as const },
    { ...base, id: "e4", sequence: 4, occurredAt: "2026-12-09T18:00:13.000Z", type: "agent.activity" as const, activityId: "a1", kind: "command" as const, label: "Run command", status: "completed" as const, preview: "bun test", previewKind: "command" as const },
  ];
  const rows = canonicalChatPresentation({ ...snapshot, activities })
    .flatMap((turn) => turn.work.flatMap((entry) => entry.kind === "activity-group" ? entry.activities : []));
  expect(rows.map((row) => [row.startedAt, row.endedAt])).toEqual([
    ["2026-12-09T18:00:00.000Z", "2026-12-09T18:00:00.100Z"],
    ["2026-12-09T18:00:01.000Z", "2026-12-09T18:00:13.000Z"],
  ]);
  const { container } = render(<ConversationActivityGroup activities={[...rows, { id: "live", kind: "command", state: "running", label: "Run command", startedAt: "2026-12-09T18:00:14.000Z" }]} callbacks={{ copyText: vi.fn() }} />);
  expect([...container.querySelectorAll(".st-work-row")].map((row) => row.querySelector(".st-work-meta")?.textContent ?? null)).toEqual(["0.1s", "12s", null]);
});

// Fault: a step seen only as its completion event would show an invented "0.1s".
it("shows no duration for a step whose only event is its completion", () => {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = snapshot.runs[0]!;
  const activities = [{ chatId: snapshot.chat.id, runId: run.id, id: "e1", sequence: 1, occurredAt: "2026-12-09T18:00:00.000Z", type: "tool.progress" as const, toolCallId: "t1", label: "Read", status: "completed" as const }];
  const rows = canonicalChatPresentation({ ...snapshot, activities })
    .flatMap((turn) => turn.work.flatMap((entry) => entry.kind === "activity-group" ? entry.activities : []));
  expect(rows[0]?.endedAt).toBeUndefined();
});
