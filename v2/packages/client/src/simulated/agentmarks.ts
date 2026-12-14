import {
  AgentId,
  ComputerId,
  SessionId,
  type AgentInstallation,
  type Session,
  type SessionChildKind,
} from "@mos/contracts";

import type { WorldSnapshot } from "../index.ts";
import { freshInstallWorld } from "./index.ts";

const computerId = ComputerId.parse("cmp_this");
const parentId = SessionId.parse("ses_review");
const demoInstalled = new Set(["claude", "codex", "antigravity"]);

export const demoAgentInstallations: readonly AgentInstallation[] = AgentId.options.map((id) =>
  demoInstalled.has(id) ? { id, installed: true, version: null } : { id, installed: false, version: null },
);

export const agentTreeDemo = (now = Date.now()): WorldSnapshot => {
  const startedAt = new Date(now - 360_000).toISOString();
  const at = { computerId, projectId: null, accountId: null, branch: null, startedAt, updatedAt: startedAt };
  const child = (
    slug: string,
    title: string,
    childKind: SessionChildKind,
    harness: string | null,
    status: Session["status"],
  ): Session => ({
    ...at,
    id: SessionId.parse(`ses_${slug}`),
    parentId,
    childKind,
    title,
    harness,
    kind: harness ? "agent" : "terminal",
    status,
  });
  const sessions: Session[] = [
    {
      ...at,
      id: parentId,
      kind: "agent",
      name: "Matrix 2.0",
      title: "Review terminal changes",
      harness: "claude",
      status: "working",
    },
    child("dev", "Development shell", "shell", null, "idle"),
    child("places", "Place pages", "subagent", "codex", "working"),
    child("terminal", "Terminal shortcuts", "subagent", "codex", "needs-you"),
    child("server", "Preview server", "process", null, "working"),
    child("chat", "Chat headers", "subagent", "agy", "done"),
    child("files", "Files audit", "subagent", "pi", "idle"),
    child("checks", "Regression checks", "subagent", "opencode", "working"),
  ];
  return { ...freshInstallWorld, sessions };
};
