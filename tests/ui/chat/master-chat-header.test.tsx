// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MasterChatHeader } from "../../../packages/ui/src/chat/MasterChatHeader.js";
import { chatRowStatus, chatRowStatusLabel } from "../../../packages/ui/src/chat/chat-row-status.js";
import type { CanonicalChatRecord } from "@matrix-os/contracts";

afterEach(cleanup);

it("names what the master chat sees and omits counts whose source is absent", () => {
  render(<MasterChatHeader scope="global" sees={{ computers: 3, projects: 1, tools: 0 }} />);
  expect(screen.getByText("Master chat · sees every computer and project")).toBeTruthy();
  expect(screen.getByText("3 computers")).toBeTruthy();
  expect(screen.getByText("1 project")).toBeTruthy();
  expect(screen.getByText("0 connected tools")).toBeTruthy();
  expect(screen.queryByText(/agents?$/)).toBeNull();
});

it("shows one computer's scope and no Sees row when nothing is known", () => {
  render(<MasterChatHeader scope="computer:build-server" />);
  expect(screen.getByText("Master chat · sees build-server")).toBeTruthy();
  expect(screen.queryByLabelText("Sees")).toBeNull();
});

const record = (attention: string, updatedAt: string, activeRun = false) => ({
  chat: { id: "chat_a", attention, updatedAt },
  ...(activeRun ? { activeRun: {} } : {}),
}) as unknown as CanonicalChatRecord;

// Fault: a status dot keeps claiming "Working" long after the stream went quiet.
it("marks live statuses stale after 60 s without an update, and never idle ones", () => {
  const now = Date.parse("2026-12-08T02:00:00.000Z");
  const fresh = chatRowStatus(record("none", "2026-12-08T01:59:30.000Z", true), now);
  expect(fresh).toMatchObject({ kind: "working", stale: false });
  const old = chatRowStatus(record("approval_required", "2026-12-08T01:58:00.000Z"), now);
  expect(old).toMatchObject({ kind: "needs_you", stale: true });
  expect(chatRowStatusLabel(old)).toBe("Needs you · not updated recently");
  expect(chatRowStatus(record("approval_required", "2026-12-08T01:58:00.000Z"), now, "2026-12-08T01:59:50.000Z").stale).toBe(false);
  expect(chatRowStatus(record("none", "2026-01-01T00:00:00.000Z"), now)).toMatchObject({ kind: "idle", stale: false });
  expect(chatRowStatus(record("failed", "2026-12-08T01:59:59.000Z"), now).kind).toBe("failed");
});
