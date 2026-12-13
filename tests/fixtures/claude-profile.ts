import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { vi } from "vitest";
import { resolveHarnessAccountEnv } from "../../packages/gateway/src/ai-accounts/profile-dirs";
import { createClaudePoolProfileResolver, type ClaudePoolBinding } from "../../packages/gateway/src/ai-accounts/claude-profile-resolver";
import type { CanonicalCliSpawn } from "../../packages/gateway/src/chat/cli-process";

/**
 * Two isolated Claude pool profiles under one owner home, read through WS-15's real resolver
 * (same fixture shape as its own suite: real profile directories, a simulated `auth status`).
 */
export const profileRuntime = { ownerId: "owner_claude", machineId: "machine_fixture", runtimeSlot: "primary" };
const now = () => new Date("2026-12-10T12:00:00Z");

export type ProfileFixtureMember = {
  memberId: string; instanceId: string; accountRef: string; kind: ClaudePoolBinding["kind"];
  email: string; orgId?: string; subscriptionType: string;
};

export async function claudeProfileWorld(home: string, members: ProfileFixtureMember[], runtime = profileRuntime) {
  const bindings = new Map<string, ClaudePoolBinding>();
  const statusByDirectory = new Map<string, Record<string, unknown>>();
  const directories: Record<string, string> = {};
  for (const member of members) {
    const directory = (await resolveHarnessAccountEnv(home, "claude", member.memberId)).CLAUDE_CONFIG_DIR!;
    directories[member.instanceId] = directory;
    const login = { email: member.email, ...(member.orgId ? { orgId: member.orgId } : {}), subscriptionType: member.subscriptionType };
    statusByDirectory.set(directory, { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", configDirectory: directory, ...login });
    bindings.set(member.instanceId, { ...runtime, instanceId: member.instanceId, accountRef: member.accountRef, generation: 1,
      memberId: member.memberId, kind: member.kind, revoked: false,
      principalFingerprint: createHash("sha256").update(JSON.stringify([member.email, member.orgId ?? null])).digest("hex") });
  }
  const readBinding = vi.fn(async (instanceId: string) => {
    const binding = bindings.get(instanceId);
    return binding ? { ...binding } : null;
  });
  // The pinned CLI reports the profile it was started with: its explicit config directory.
  const runCommand = vi.fn(async (_command: string, _args: string[], options: { env: Record<string, string | undefined> }) => {
    const status = statusByDirectory.get(options.env.CLAUDE_CONFIG_DIR ?? "");
    return { stdout: JSON.stringify(status ?? { loggedIn: false }) };
  });
  const resolver = createClaudePoolProfileResolver({ runtime, readBinding, cwd: home, environment: { HOME: home },
    executable: "/test/claude", now, runCommand: runCommand as never, assertProfileAvailable: async () => {} });
  return { bindings, directories, readBinding, runCommand, resolver, statusByDirectory };
}

/** A fake Claude CLI process: answers with its init line and the scripted result lines. */
export function fakeClaudeChild(lines: unknown[]) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(),
    stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; }, end: vi.fn() },
  });
  queueMicrotask(() => {
    for (const line of lines) child.stdout.emit("data", Buffer.from(`${JSON.stringify(line)}\n`));
    child.emit("exit", 0, null);
  });
  return child;
}

export function fakeClaudeDriver(script: () => unknown[] = () => [
  { type: "system", subtype: "init", session_id: "session_fresh", model: "claude-opus-5" },
  { type: "result", subtype: "success", result: "done", session_id: "session_fresh" },
]) {
  return vi.fn<CanonicalCliSpawn>(() => fakeClaudeChild(script()) as never);
}
