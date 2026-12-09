// Detects: agents that never report 7501 staying "idle" while blocked on a
// prompt, and the fallback costing unbounded screen reads (spec 2772 S4).
import { describe, expect, it, vi } from "vitest";
import { createAgentScreenFallback } from "../../packages/terminal-runtime/src/agent-detection/screen-fallback.js";

const PROMPT = [
  "────────────────────────────────────────",
  " Bash command",
  "   rm -rf build",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
  "",
  " Esc to cancel · Tab to amend · ctrl+e to explain",
].join("\n");

function harness(screens: Record<string, string>) {
  let now = 0;
  const read = vi.fn(async (address: string) => screens[address] ?? "");
  const fallback = createAgentScreenFallback({ read, now: () => now, minIntervalMs: 2_000, maxReadsPerPass: 2 });
  return { fallback, read, advance: (ms: number) => { now += ms; }, screens };
}

describe("agent screen fallback", () => {
  it("reads only agents that never reported 7501 and have a manifest", async () => {
    const h = harness({ t1: PROMPT, t2: PROMPT, t3: PROMPT });
    const result = await h.fallback.detect([
      { address: "t1", agent: "claude", title: "", reported: false },
      { address: "t2", agent: "claude", title: "", reported: true },
      { address: "t3", agent: null, title: "", reported: false },
    ]);
    expect(h.read.mock.calls.map(([address]) => address)).toEqual(["t1"]);
    expect(result.get("t1")).toMatchObject({ agent: "claude", state: "blocked", visibleBlocker: true });
    expect(result.has("t2")).toBe(false);
  });

  it("reads each terminal at most once per interval and caps reads per pass", async () => {
    const h = harness({ t1: PROMPT, t2: PROMPT, t3: PROMPT });
    const candidates = ["t1", "t2", "t3"].map((address) => ({ address, agent: "claude", title: "", reported: false }));
    await h.fallback.detect(candidates);
    expect(h.read).toHaveBeenCalledTimes(2);
    await h.fallback.detect(candidates);
    expect(h.read).toHaveBeenCalledTimes(3);
    const again = await h.fallback.detect(candidates);
    expect(h.read).toHaveBeenCalledTimes(3);
    expect(again.get("t1")).toMatchObject({ state: "blocked" });
    h.advance(2_000);
    await h.fallback.detect(candidates);
    expect(h.read).toHaveBeenCalledTimes(5);
  });

  it("uses the OSC title without a screen read when a title rule decides", async () => {
    const h = harness({});
    const result = await h.fallback.detect([{ address: "t1", agent: "claude", title: "⠂ Fixing CI", reported: false }]);
    expect(result.get("t1")).toMatchObject({ state: "working", ruleId: "osc_title_working" });
  });

  it("leaves working only after two idle reads in a row (Herdr's pending idle)", async () => {
    const h = harness({ t1: "" });
    const candidate = [{ address: "t1", agent: "claude", title: "⠂ busy", reported: false }];
    expect((await h.fallback.detect(candidate)).get("t1")?.state).toBe("working");
    candidate[0]!.title = "";
    h.screens.t1 = "plain";
    h.advance(2_000);
    expect((await h.fallback.detect(candidate)).get("t1")?.state).toBe("working");
    candidate[0]!.title = "✳ done";
    h.advance(2_000);
    expect((await h.fallback.detect(candidate)).get("t1")?.state).toBe("idle");
  });

  it("forgets terminals that are no longer candidates and survives a failed read", async () => {
    const h = harness({ t1: PROMPT });
    h.read.mockRejectedValueOnce(new Error("gone"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = await h.fallback.detect([{ address: "t1", agent: "claude", title: "", reported: false }]);
    expect(first.has("t1")).toBe(false);
    await h.fallback.detect([]);
    expect(h.fallback.size()).toBe(0);
    warn.mockRestore();
  });
});
