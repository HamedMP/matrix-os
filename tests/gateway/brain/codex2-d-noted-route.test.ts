import { describe, expect, it } from "vitest";
import type { BrainAnswerPort, BrainAnswerRoute } from "../../../packages/gateway/src/brain/ask/service.js";
import { testAllowance, createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
const MISO = JSON.stringify({ noted: [{ kind: "pet", label: "Miso", detail: "cat" }] });

/**
 * A port with the production adapter's contract (ask/kernel-answer.ts): completion runs only on the
 * route object `describe` returned, and refuses a call without one.
 */
function routeBoundAnswer(state: { available: boolean; label: string; reply: string | Error }) {
  const described: BrainAnswerRoute[] = [];
  const calls: Array<{ prompt: string; route: BrainAnswerRoute | undefined }> = [];
  const port: BrainAnswerPort = {
    describe: async () => {
      const route: BrainAnswerRoute = state.available
        ? { available: true, label: state.label, allowsGoogleData: false, routeId: `route:${state.label}` }
        : { available: false, label: "", allowsGoogleData: false };
      described.push(route);
      return route;
    },
    complete: async (prompt, _signal, route) => {
      if (!route?.available || !route.routeId || !described.includes(route)) throw new Error("BrainAskRouteUnavailable");
      calls.push({ prompt, route });
      if (state.reply instanceof Error) throw state.reply;
      return state.reply;
    },
  };
  return { port, calls, described };
}

async function start(h: BrainHarness) {
  return (await (await h.request("/onboarding/start", { method: "POST" })).json()).session;
}
async function turn(h: BrainHarness, session: { id: string; revision: number }, text: string) {
  const res = await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: session.id, baseRevision: session.revision, text }) });
  expect(res.status).toBe(200);
  return (await res.json()).session;
}

describe("Codex r2 P1-1: Her's Noted chips name the route that actually made them", () => {
  it("completes each turn on the route it resolved for that turn, so the model is really called", async () => {
    const state = { available: true, label: "Matrix AI", reply: MISO as string | Error };
    const { port, calls, described } = routeBoundAnswer(state);
    const h = await createBrainHarness({ answer: port, ports: { "lifecycle.freeOnboardingAllowance": testAllowance } });
    try {
      const started = await start(h);
      const one = await turn(h, started, "We have a cat.");
      expect(calls).toHaveLength(1);
      expect(calls[0]!.route).toBe(described.at(-1));
      expect(one.noted.map((chip: { label: string }) => chip.label)).toEqual(["Miso"]);
      expect(one.notedBy).toEqual({ kind: "model", label: "Matrix AI" });
      // The stored session says the same after a reload.
      expect((await (await h.request("/onboarding")).json()).session.notedBy).toEqual({ kind: "model", label: "Matrix AI" });
    } finally {
      await h.close();
    }
  });

  it("records local rules for a turn whose route is gone or whose call fails, and sends nothing without a route", async () => {
    const state = { available: true, label: "Matrix AI", reply: MISO as string | Error };
    const { port, calls } = routeBoundAnswer(state);
    const h = await createBrainHarness({ answer: port, ports: { "lifecycle.freeOnboardingAllowance": testAllowance } });
    try {
      const started = await start(h);
      expect(started.notedBy).toEqual({ kind: "model", label: "Matrix AI" });
      // The owner removed the route after the session started.
      state.available = false;
      const one = await turn(h, started, "I live in Porto.");
      expect(calls).toHaveLength(0);
      expect(one.noted.map((chip: { label: string }) => chip.label)).toEqual(["Porto"]);
      expect(one.notedBy).toEqual({ kind: "local_rules", label: "On this computer" });
      // The route is back but its call fails: the chips come from this computer, and the session says so.
      state.available = true;
      state.reply = new Error("upstream");
      const two = await turn(h, one, "I work at Finna.");
      expect(calls).toHaveLength(1);
      expect(two.noted.map((chip: { label: string }) => chip.label)).toEqual(["Porto", "Finna"]);
      expect(two.notedBy).toEqual({ kind: "local_rules", label: "On this computer" });
    } finally {
      await h.close();
    }
  });

  it("uses a route chosen after the session started, and names the route the owner switched to", async () => {
    const state = { available: false, label: "Matrix AI", reply: MISO as string | Error };
    const { port, calls } = routeBoundAnswer(state);
    const h = await createBrainHarness({ answer: port, ports: { "lifecycle.freeOnboardingAllowance": testAllowance } });
    try {
      const started = await start(h);
      expect(started.notedBy).toEqual({ kind: "local_rules", label: "On this computer" });
      state.available = true;
      state.label = "Claude";
      const one = await turn(h, started, "We have a cat.");
      expect(calls).toHaveLength(1);
      expect(one.notedBy).toEqual({ kind: "model", label: "Claude" });
    } finally {
      await h.close();
    }
  });
});
