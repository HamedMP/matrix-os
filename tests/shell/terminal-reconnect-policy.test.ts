// Outcome: a terminal pane whose socket keeps closing backs off instead of re-attaching in a tight loop,
// stops on a refusal that will repeat, and waits while the page is hidden.
// Faults detected: retries without delay or growth, unbounded or unjittered delays, a quick open/close
// resetting the backoff, retrying a definitive refusal, reconnecting from a hidden page.
import { describe, expect, it } from "vitest";
import { classifyTerminalClose, createTerminalReconnectPolicy } from "../../shell/src/components/terminal/terminal-reconnect-policy";

function policy(overrides: { random?: () => number; hidden?: { value: boolean }; clock?: { t: number } } = {}) {
  const clock = overrides.clock ?? { t: 0 };
  const hidden = overrides.hidden ?? { value: false };
  return createTerminalReconnectPolicy({
    random: overrides.random ?? (() => 0.5),
    now: () => clock.t,
    isHidden: () => hidden.value,
  });
}

function retryDelays(p: ReturnType<typeof createTerminalReconnectPolicy>, count: number, code = 1006): number[] {
  const delays: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const decision = p.closed(code);
    if (decision.kind !== "retry") throw new Error(`expected retry, got ${decision.kind}`);
    delays.push(decision.delayMs);
    expect(p.mayConnect()).toBe(false);
    expect(p.due()).toBe(true);
  }
  return delays;
}

describe("terminal reconnect policy", () => {
  it("backs off exponentially from 250-500 ms to a 30 s cap", () => {
    expect(retryDelays(policy({ random: () => 0 }), 9)).toEqual([250, 500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
    expect(retryDelays(policy({ random: () => 1 }), 9)).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });

  it("keeps every jittered delay within half-to-full of its ceiling", () => {
    let seed = 7;
    const random = () => { seed = (seed * 16_807) % 2_147_483_647; return seed / 2_147_483_647; };
    const delays = retryDelays(policy({ random }), 12);
    delays.forEach((delay, attempt) => {
      const ceiling = Math.min(30_000, 500 * 2 ** attempt);
      expect(delay).toBeGreaterThanOrEqual(ceiling / 2);
      expect(delay).toBeLessThanOrEqual(ceiling);
    });
  });

  it("blocks other connect paths while a retry is scheduled", () => {
    const p = policy();
    expect(p.mayConnect()).toBe(true);
    p.closed(1006);
    expect(p.mayConnect()).toBe(false);
    p.due();
    expect(p.mayConnect()).toBe(true);
  });

  it("does not reset the backoff for a socket that opened and closed at once", () => {
    const clock = { t: 0 };
    const p = policy({ clock, random: () => 1 });
    const delays: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      p.opened();
      clock.t += 5;
      const decision = p.closed(1000);
      if (decision.kind === "retry") delays.push(decision.delayMs);
      p.due();
    }
    expect(delays).toEqual([500, 1_000, 2_000, 4_000]);
  });

  it("resets the backoff after a connection that stayed open", () => {
    const clock = { t: 0 };
    const p = policy({ clock, random: () => 1 });
    retryDelays(p, 5);
    p.opened();
    clock.t += 10_000;
    expect(p.closed(1006)).toEqual({ kind: "retry", delayMs: 500, attempt: 0 });
  });

  it.each([1008, 1002, 1003, 1007, 4401, 4403, 4404, 4423])("stops on definitive close code %i", (code) => {
    const p = policy();
    expect(p.closed(code)).toEqual({ kind: "stop" });
    expect(p.mayConnect()).toBe(false);
    expect(p.due()).toBe(false);
  });

  // WS-1 (2026-12-09): older gateways also send authorization_failed when the runtime stream is gone, so that frame
  // alone is not a permanent refusal. Fault detected: a terminal stranded after one transient stream loss.
  it("backs off on authorization_failed and stops only after 3 in a row; a healthy socket resets the count", () => {
    const clock = { t: 0 };
    const p = policy({ clock });
    const refuse = () => { p.opened(); p.noteServerError("authorization_failed"); return p.closed(1005); };
    expect(refuse().kind).toBe("retry");
    expect(refuse().kind).toBe("retry");
    expect(refuse()).toEqual({ kind: "stop" });
    p.resume();
    expect(refuse().kind).toBe("retry");
    p.opened(); clock.t += 20_000; expect(p.closed(1006).kind).toBe("retry");
    expect(refuse().kind).toBe("retry");
    expect(refuse().kind).toBe("retry");
    expect(classifyTerminalClose(1005, "authorization_failed")).toBe("ambiguous");
  });

  it.each(["invalid_request", "session_not_found"])("stops when the gateway said %s before closing", (code) => {
    const p = policy();
    p.opened();
    p.noteServerError(code);
    expect(p.closed(1005)).toEqual({ kind: "stop" });
  });

  it("retries a runtime_unavailable close, and a stale error code does not outlive its socket", () => {
    const p = policy();
    p.opened();
    p.noteServerError("runtime_unavailable");
    expect(p.closed(1005).kind).toBe("retry");
    p.due();
    p.opened();
    expect(p.closed(1005).kind).toBe("retry");
  });

  it.each([undefined, 1000, 1001, 1005, 1006, 1011, 1012, 1013, 1014, 4500])("treats close %s as transient", (code) => {
    expect(classifyTerminalClose(code)).toBe("transient");
  });

  it("waits while the page is hidden and resumes from the start when shown", () => {
    const hidden = { value: true };
    const p = policy({ hidden, random: () => 1 });
    expect(p.closed(1006)).toEqual({ kind: "wait-visible" });
    expect(p.mayConnect()).toBe(false);
    hidden.value = false;
    p.resume();
    expect(p.mayConnect()).toBe(true);
    expect(p.closed(1006)).toEqual({ kind: "retry", delayMs: 500, attempt: 0 });
  });

  it("a retry that comes due while the page is hidden waits for the page", () => {
    const hidden = { value: false };
    const p = policy({ hidden });
    p.closed(1006);
    hidden.value = true;
    expect(p.due()).toBe(false);
    expect(p.mayConnect()).toBe(false);
  });

  it("a user resume after a definitive stop allows one fresh attempt", () => {
    const p = policy();
    p.closed(1008);
    p.resume();
    expect(p.mayConnect()).toBe(true);
    expect(p.attempt).toBe(0);
  });

  // Older gateways (packages/gateway/src/herdr/ws.ts fail()) close with 1008 for "Terminal unavailable" (no adapter
  // yet) and attach_failed, which are runtime failures; WS-1's candidate moves them to 1013. Fault detected: a
  // terminal stopping for good on a gateway restart. A 44xx close stays definitive even with the generic frame.
  it("a legacy 1008 after an unavailable/attach_failed/capacity frame backs off; 4404 + attach_failed stops", () => {
    for (const code of ["unavailable", "attach_failed", "capacity"]) {
      expect(classifyTerminalClose(1008, code)).toBe("transient");
      const p = policy();
      p.opened();
      p.noteServerError(code);
      expect(p.closed(1008).kind).toBe("retry");
    }
    expect(classifyTerminalClose(1008)).toBe("definitive");
    expect(classifyTerminalClose(4404, "attach_failed")).toBe("definitive");
    expect(classifyTerminalClose(4403)).toBe("definitive");
    expect(classifyTerminalClose(1013, "unavailable")).toBe("transient");
    expect(classifyTerminalClose(1012)).toBe("transient");
  });
});
