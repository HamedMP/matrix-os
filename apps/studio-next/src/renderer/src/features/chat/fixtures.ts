import type { TranscriptItem } from "./transcript";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only): the chat states drawn in Figma, for pixel
 * comparison. Never shown with live data. Pick a state with `&chat=<state>` and open the
 * "Flaky reconnect test" or "Landing copy" sidebar row.
 *   streaming  3b.3 (3036:1359)  running work log, streaming reply, Stop
 *   approval   3b.4 (3036:1942) / 4.2 dark (3064:23175)  diff card + command approval
 *   error      3b.5 (3036:2554)  failure notice with Retry, drafted follow-up
 * Live data has no exit codes, per-step durations or diff hunks yet (see the report's backend gaps).
 */
export type FixtureState = "streaming" | "approval" | "error";

export interface ChatFixture {
  subtitle: string;
  items: TranscriptItem[];
  running: boolean;
  draft?: string;
  approval?: { title: string; command: string; where: string };
}

const ASK = "The reconnect test fails about 1 in 5 runs on CI. Can you find why and fix it?";

export const CHAT_FIXTURES: Record<FixtureState, ChatFixture> = {
  streaming: {
    subtitle: "matrix-os · fix-ci · Main computer",
    running: true,
    items: [
      { kind: "user", id: "u1", text: ASK },
      {
        kind: "work", id: "w1", label: "Working for 48s", count: "· 4 steps", running: true,
        steps: [
          { id: "s1", verb: "Read", target: "packages/gateway/src/terminal/reconnect.ts", state: "done", tool: "read", duration: "0.1s" },
          { id: "s2", verb: "Searched", target: "“setTimeout(reconnect” in packages/", state: "done", tool: "search", duration: "0.3s" },
          { id: "s3", verb: "Ran", target: "bun run test -- terminal/reconnect", state: "failed", tool: "command", duration: "exit 1", output: "✗ reconnect › waits for close (timeout)" },
          { id: "s4", verb: "Ran", target: "bun run test -- terminal/reconnect --repeat 20", state: "running", tool: "command", duration: "12s" },
        ],
      },
      {
        kind: "assistant", id: "a1", streaming: true, meta: "Opus 5 · 14s",
        text: "The test waits on a fixed 2s timer while CI closes the socket late. I’m making the timer injectable so the test can drive it, then checking the other reconnect tests for the same pattern",
      },
    ],
  },
  approval: {
    subtitle: "matrix-os · fix-ci · Main computer",
    running: true,
    items: [
      { kind: "user", id: "u1", text: ASK },
      { kind: "work", id: "w1", label: "Worked for 1m 12s", count: "· 6 steps", running: false, steps: [] },
      { kind: "assistant", id: "a1", streaming: false, meta: "Opus 5 · 14s", text: "Found it: the test races the socket close against a fixed 2s timer. I made the timer injectable and the reconnect now waits for the close event." },
      {
        kind: "diff", id: "d1", path: "packages/gateway/src/terminal/reconnect.ts", adds: 2, dels: 1,
        lines: [
          { kind: "context", number: 41, text: "  const socket = connect(url);" },
          { kind: "del", number: 42, text: "  setTimeout(reconnect, 2000);" },
          { kind: "add", number: 42, text: "  const timer = deps.timer ?? setTimeout;" },
          { kind: "add", number: 43, text: "  socket.once(\"close\", () => timer(reconnect, 2000));" },
          { kind: "context", number: 44, text: "  return socket;" },
        ],
      },
      { kind: "assistant", id: "a2", streaming: false, meta: "Opus 5 · 14s", text: "I want to run the reconnect suite 20 times to confirm it is stable." },
    ],
    approval: { title: "claude wants to run a command", command: "bun run test -- terminal/reconnect", where: "in matrix-os · Main computer" },
  },
  error: {
    subtitle: "kiki · Main computer",
    running: false,
    draft: "Try again, and give me a fourth option that mentions the pantry.",
    items: [
      { kind: "user", id: "u1", text: "Write three headline options for the kiki landing page. Short, no buzzwords." },
      { kind: "work", id: "w1", label: "Worked for 9s", count: "· 1 step", running: false, steps: [{ id: "s1", verb: "Read", target: "kiki/landing/copy.md", state: "done", tool: "read", duration: "0.1s" }] },
      { kind: "assistant", id: "a1", streaming: false, meta: "Opus 5 · 14s", text: "Here are three directions:\n\n1. Your kitchen, organised.\n2. Recipes that remember what you have." },
      { kind: "notice", id: "n1", turnId: "cturn_fixture", tone: "failed", message: "The model stopped before finishing. Your message is saved.", actions: [{ kind: "retry", label: "Retry" }] },
    ],
  },
};

export function fixtureState(title: string): FixtureState | null {
  const requested = new URLSearchParams(location.search).get("chat");
  if (requested === "streaming" || requested === "approval" || requested === "error") return requested;
  if (title === "Landing copy") return "error";
  if (title === "Flaky reconnect test") return "streaming";
  return null;
}
