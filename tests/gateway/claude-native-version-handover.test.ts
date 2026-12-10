import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { ClaudeNativeSessionPool } from "../../packages/gateway/src/chat/claude-native-session.js";
import type { CanonicalProviderRunInput } from "../../packages/gateway/src/chat/provider-adapter.js";
import { input, NativeChild, ready, setup } from "./claude-native-session-fixture.js";

// ENG-355: a Gmail continuation approves a Claude Code build before the turn starts. For every
// path that can serve a turn, the approved build (the retained child's build when `runTurn` will
// reuse it, else the upgraded executable's) must be the build of the child that actually serves
// the turn, and the init frame that turn receives must name that same build. The real pool
// `runTurn` is the oracle.
const RETAINED = "2.1.317", UPGRADED = "2.1.334";
const prompt = "native scheduled prompt";
const job = { id: "abcdef01", cron: "* * * * *", promptSha256: createHash("sha256").update(prompt).digest("hex"), recurring: true };
class IdleChild extends NativeChild {
  ack(requestId: string) { this.emitFrame({ type: "control_response", response: { subtype: "success", request_id: requestId, response: { added: [], removed: [], errors: {} } } }); }
}
type Fixture = ReturnType<typeof setup>;
type Source = { sourceFingerprint: string; legacySourceFingerprints?: string[] };
const resumed = (runId: string, sessionId = "native_1") => ({ ...input(runId), resumeState: { sessionId } });

/** A held 2.1.317 child with a native schedule; the executable on disk is then upgraded. */
async function heldChild(): Promise<Fixture> {
  const f = setup(); const first = f.turn(); await ready();
  f.children[0]!.createJob(); f.children[0]!.result(); await first.promise;
  f.spawnFn.mockImplementation(() => { const child = new NativeChild(); child.version = UPGRADED; f.children.push(child); return child; });
  return f;
}
function approve(pool: ClaudeNativeSessionPool, turnInput: CanonicalProviderRunInput, source: Source) {
  return pool.retainedVersion({ input: turnInput, schedulingAllowed: true, ...source }) ?? UPGRADED;
}
/** Run an ordinary turn and report the build that served it. */
async function serve(f: Fixture, turnInput: CanonicalProviderRunInput, source: Source, routineCallback?: string) {
  const approved = approve(f.pool, turnInput, source);
  const before = f.children.length;
  // The adapter hands the same resolved source to the approval check and to `runTurn`.
  const run = f.turn(turnInput, { ...source, schedulingAllowed: true }, routineCallback); await ready();
  const child = f.children.length > before ? f.children.at(-1)! : f.children[0]!;
  const init = run.output.find(frame => frame.type === "system" && frame.subtype === "init");
  child.result(); await run.promise;
  return { approved, served: child.version, init: init?.claude_code_version };
}

const paths: Array<[string, () => Promise<{ approved: string; served: string; init: unknown }>]> = [
  ["a new turn (no resume)", async () => serve(await heldChild(), input("run_2"), { sourceFingerprint: "source_a" })],
  ["an idle resume of the held child", async () => serve(await heldChild(), resumed("run_2"), { sourceFingerprint: "source_a" })],
  ["a resume with a changed source", async () => serve(await heldChild(), resumed("run_2"), { sourceFingerprint: "source_b" })],
  ["a resume of another session", async () => serve(await heldChild(), resumed("run_2", "native_2"), { sourceFingerprint: "source_a" })],
  ["a routine-hook phase on the held child", async () => serve(await heldChild(), resumed("run_2"), { sourceFingerprint: "source_a" }, "bash_phase_b")],
  ["a scheduled turn on the held child", async () => {
    const f = await heldChild();
    let result: Promise<{ approved: string; served: string; init: unknown }> | undefined;
    f.pool.setScheduledHandler(async request => {
      const tick = { ...resumed("run_tick"), nativeScheduled: { sourceRunId: request.sourceRunId, sessionId: request.sessionId, promptId: request.promptId } };
      result = serve(f, tick, { sourceFingerprint: "source_a" });
    });
    f.children[0]!.prompt(); await vi.waitFor(() => expect(result).toBeDefined());
    return result!;
  }],
  ["a resume of a recovered (replayed) session through a legacy source", async () => {
    const f = setup(); const child = new IdleChild(); child.initialized = true; child.version = RETAINED;
    await f.pool.restoreIdle({ input: input(), sessionId: "native_1", sourceFingerprint: "source_a", deadlineMs: Date.now() + 10_000, jobs: [job],
      launchProtected: () => child, admitRecoveredPhase: vi.fn(async () => {}) });
    f.children.push(child);
    f.spawnFn.mockImplementation(() => { const next = new NativeChild(); next.version = UPGRADED; f.children.push(next); return next; });
    return serve(f, resumed("run_2"), { sourceFingerprint: "source_current", legacySourceFingerprints: ["source_a"] });
  }],
];

it.each(paths)("approves the build that actually serves %s", async (_path, run) => {
  const { approved, served, init } = await run();
  expect(approved).toBe(served);
  // Gmail compares any init line against the approved build; it must never contradict it.
  if (init !== undefined) expect(init).toBe(approved);
});
