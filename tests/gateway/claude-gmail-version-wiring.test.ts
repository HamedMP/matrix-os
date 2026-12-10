import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createClaudeChatProviderAdapter } from "../../packages/gateway/src/chat/claude-provider-adapter.js";
import { createClaudeNativeSessionPool } from "../../packages/gateway/src/chat/claude-native-session.js";
import { createMatrixMcpCapabilityRegistry } from "../../packages/gateway/src/chat/matrix-mcp-launch.js";
import type { CanonicalCliSpawn } from "../../packages/gateway/src/chat/cli-process.js";
import { createChatRunRouteRegistry } from "../../packages/gateway/src/google-data/runtime/chat-run-routes.js";
import { input, NativeChild } from "./claude-native-session-fixture.js";

// ENG-355: Gmail in Claude chat must work on every reviewed-family Claude Code build, and the
// route identity must name the build the CLI actually runs.
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function run(probed: string, reported: string) {
  const homePath = await mkdtemp(join(tmpdir(), "claude-gmail-version-")); roots.push(homePath);
  await writeFile(join(homePath, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "423e4567-e89b-42d3-a456-426614174000" } }));
  const children: NativeChild[] = [];
  const spawnFn = vi.fn<CanonicalCliSpawn>(() => { const child = new NativeChild(); child.version = reported; children.push(child); return child; });
  const pool = createClaudeNativeSessionPool({ protocolQualified: true, onScheduledPhase: async () => undefined });
  const routes = createChatRunRouteRegistry();
  const capabilities = createMatrixMcpCapabilityRegistry({ configuredOwnerId: "owner_1" });
  const adapter = createClaudeChatProviderAdapter({ homePath, nativeSessions: pool, spawnFn, gmailChatRoutes: routes,
    matrixMcpCapabilityIssuer: capabilities,
    resolveNativeProtocol: async () => ({ command: "/qualified/claude", qualified: true, version: probed }),
    resolveSessionSource: async () => ({ fingerprint: "source_a", schedulingAllowed: true }),
    resolveCredentialEnv: async () => ({ HOME: homePath }) });
  const events = Array.fromAsync(adapter.start(input("run_1")));
  await vi.waitFor(() => expect(children[0]?.frames.some(frame => frame.type === "user")).toBe(true));
  children[0]!.emitFrame({ type: "system", subtype: "init", session_id: "native_1", claude_code_version: reported, model: "claude-opus-4-5-20251101" });
  return { routes, finish: async () => { children[0]!.result(); await events; await pool.close(); capabilities.close(); } };
}

it.each(["2.1.317", "2.1.334"])("registers the Gmail route with the observed Claude Code build %s", async version => {
  const f = await run(version, version);
  try {
    await vi.waitFor(() => expect(f.routes.lookup("owner_1", "run_1")).not.toBeNull());
    expect(f.routes.lookup("owner_1", "run_1")!.entry.identity.harnessVersion).toBe(`claude-code-${version}`);
  } finally { await f.finish(); }
});

it("never registers a Gmail route when the live CLI reports an unqualified build", async () => {
  const f = await run("2.1.334", "2.1.316");
  try {
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(f.routes.lookup("owner_1", "run_1")).toBeNull();
  } finally { await f.finish(); }
});

it("keeps Gmail on a retained native child after an in-place CLI upgrade, naming the build that actually runs", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "claude-gmail-version-")); roots.push(homePath);
  await writeFile(join(homePath, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "423e4567-e89b-42d3-a456-426614174000" } }));
  const children: NativeChild[] = [];
  const spawnFn = vi.fn<CanonicalCliSpawn>(() => { const child = new NativeChild(); children.push(child); return child; });
  const pool = createClaudeNativeSessionPool({ protocolQualified: true, onScheduledPhase: async () => undefined });
  const routes = createChatRunRouteRegistry();
  const capabilities = createMatrixMcpCapabilityRegistry({ configuredOwnerId: "owner_1" });
  let probed = "2.1.317";
  const adapter = createClaudeChatProviderAdapter({ homePath, nativeSessions: pool, spawnFn, gmailChatRoutes: routes,
    matrixMcpCapabilityIssuer: capabilities,
    resolveNativeProtocol: async () => ({ command: "/qualified/claude", qualified: true, version: probed }),
    resolveSessionSource: async () => ({ fingerprint: "source_a", schedulingAllowed: true }),
    resolveCredentialEnv: async () => ({ HOME: homePath }) });
  try {
    const first = Array.fromAsync(adapter.start(input("run_1")));
    await vi.waitFor(() => expect(children[0]?.frames.some(frame => frame.type === "user")).toBe(true));
    children[0]!.createJob(); children[0]!.result(); await first;
    // The CLI on disk is upgraded while the native child (and its schedule) stays alive.
    probed = "2.1.334";
    const second = Array.fromAsync(adapter.resume!({ ...input("run_2"), resumeState: { sessionId: "native_1" } }));
    await vi.waitFor(() => expect(children[0]!.frames.filter(frame => frame.type === "user")).toHaveLength(2));
    children[0]!.emitFrame({ type: "system", subtype: "init", session_id: "native_1", claude_code_version: "2.1.317", model: "claude-opus-4-5-20251101" });
    await vi.waitFor(() => expect(routes.lookup("owner_1", "run_2")).not.toBeNull());
    expect(routes.lookup("owner_1", "run_2")!.entry.identity.harnessVersion).toBe("claude-code-2.1.317");
    expect(spawnFn).toHaveBeenCalledOnce(); expect(children[0]!.kill).not.toHaveBeenCalled();
    children[0]!.result(); await second;
  } finally { await pool.close(); capabilities.close(); }
});

const SESSION = "923e4567-e89b-42d3-a456-426614174000";
// The fixture child uses a fixed non-UUID session id; Gmail continuations require a UUID session.
class UuidChild extends NativeChild {
  override emitFrame(frame: any) {
    if (["assistant", "stream_event", "user"].includes(frame.type)) frame = { session_id: SESSION, parent_tool_use_id: null, ...frame };
    this.stdout.emit("data", Buffer.from(`${JSON.stringify(frame).replaceAll('"native_1"', `"${SESSION}"`)}\n`));
  }
}

it.each([
  ["keeps the retained child and approves its build", "supervised", "2.1.317", 1],
  ["replaces the child after a permission change and approves the probed build", "full_access", "2.1.334", 2],
] as const)("Gmail continuation after an in-place CLI upgrade %s", async (_name, permissionMode, expected, spawned) => {
  const homePath = await mkdtemp(join(tmpdir(), "claude-gmail-version-")); roots.push(homePath);
  await writeFile(join(homePath, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "423e4567-e89b-42d3-a456-426614174000" } }));
  let probed = "2.1.317"; let state: "ordinary" | "gmail" = "ordinary";
  const children: UuidChild[] = [];
  const spawnFn = vi.fn<CanonicalCliSpawn>(() => { const child = new UuidChild(); child.version = probed; children.push(child); return child; });
  const pool = createClaudeNativeSessionPool({ protocolQualified: true, onScheduledPhase: async () => undefined });
  const routes = createChatRunRouteRegistry();
  const capabilities = createMatrixMcpCapabilityRegistry({ configuredOwnerId: "owner_1" });
  const continuation = { continuationState: vi.fn(async () => state), admitContinuation: vi.fn(async () => []), recordSession: vi.fn(async () => undefined) };
  const adapter = createClaudeChatProviderAdapter({ homePath, nativeSessions: pool, spawnFn, gmailChatRoutes: routes, gmailChatContinuation: continuation,
    matrixMcpCapabilityIssuer: capabilities,
    resolveNativeProtocol: async () => ({ command: "/qualified/claude", qualified: true, version: probed }),
    // The permission mode is part of the session source, so changing it replaces the retained child.
    resolveSessionSource: async ({ input: run }) => ({ fingerprint: `source_${run.permissionMode}`, schedulingAllowed: true }),
    resolveCredentialEnv: async () => ({ HOME: homePath }) });
  const pinned = (runId: string) => ({ ...input(runId), selection: { ...input(runId).selection, model: "claude-opus-4-5-20251101" } });
  try {
    const first = Array.fromAsync(adapter.start(pinned("run_1")));
    await vi.waitFor(() => expect(children[0]?.frames.some(frame => frame.type === "user")).toBe(true));
    children[0]!.createJob(); children[0]!.result(); await first;
    probed = "2.1.334"; state = "gmail";
    const second = Array.fromAsync(adapter.resume!({ ...pinned("run_2"), permissionMode, resumeState: { sessionId: SESSION } }));
    await vi.waitFor(() => expect(children[spawned - 1]?.frames.filter(frame => frame.type === "user")).toHaveLength(spawned === 1 ? 2 : 1));
    expect(spawnFn).toHaveBeenCalledTimes(spawned);
    expect(routes.lookup("owner_1", "run_2")!.entry.identity.harnessVersion).toBe(`claude-code-${expected}`);
    children.at(-1)!.emitFrame({ type: "system", subtype: "init", session_id: SESSION, claude_code_version: expected, model: "claude-opus-4-5-20251101" });
    children.at(-1)!.result();
    expect(await second).toEqual(expect.arrayContaining([{ type: "run.completed", outcome: "completed" }]));
  } finally { await pool.close(); capabilities.close(); }
});
