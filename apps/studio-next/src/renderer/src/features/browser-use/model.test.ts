import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { describe, expect, it } from "vitest";
import { fixtureRuns, fixtureSteps } from "./fixtures";
import {
  accessLine, actionErrorMessage, actionVariant, approvalDecisions, bannerCopy, cursorLabel, decisionLabel, followedRun, formatDuration, groupByComputer, runChatId, runCopy, stepTime,
} from "./model";

const runs = fixtureRuns();
const byId = (id: string): BrowserRun => runs.find((ref) => ref.run.runId === id)!.run;

describe("browser-use run state table (84.x)", () => {
  it("a browsing run offers Watch, Take control, Stop and shows the live view", () => {
    const copy = runCopy(byId("run-flights"));
    expect(copy).toMatchObject({ pill: "Browsing", tone: "working", live: true, attention: false });
    expect(copy.actions).toEqual(["watch", "take_control", "stop"]);
    expect(actionVariant("browsing", "watch", 0)).toBe("outline");
  });

  it("a risky step asks the owner with an orange card and Review first", () => {
    const copy = runCopy(byId("run-booking"));
    expect(copy).toMatchObject({ pill: "Needs your approval", tone: "needs-you", attention: true });
    expect(copy.actions[0]).toBe("review");
    expect(actionVariant("waiting_approval", "review", 0)).toBe("primary");
  });

  it("purchases never offer the chat-wide grant", () => {
    const submit = approvalDecisions(byId("run-booking").approval!);
    expect(submit.chatGrant).toBe(true);
    expect(decisionLabel("allow_once", submit.chatGrant)).toBe("Approve");
    const purchase = approvalDecisions({ ...byId("run-booking").approval!, riskClass: "purchase" });
    expect(purchase.decisions).not.toContain("allow_in_chat");
    expect(decisionLabel("allow_once", purchase.chatGrant)).toBe("Approve once");
  });

  it("first use, queued, done and failed read as Figma 84.8, 84.7 and 84.6", () => {
    expect(runCopy(byId("run-first"))).toMatchObject({ pill: "First browser task", actions: ["allow", "not_now"], live: false });
    expect(runCopy(byId("run-queued"))).toMatchObject({ pill: "Waiting for a browser", line: "2/2 windows busy · queued next", actions: ["stop"] });
    expect(runCopy(byId("run-done")).pill).toBe("Done · 14 steps · 2m 10s");
    expect(runCopy(byId("run-failed"))).toMatchObject({ pill: "Stopped", tone: "failed", line: "Timed out (3 tries) · form not submitted", actions: ["retry", "open"] });
  });

  it("the banner names who drives the tab and puts the owner's action first", () => {
    expect(bannerCopy(byId("run-recipes"), true)).toMatchObject({ mode: "agent", text: "ux-pass · codex is driving this tab from Main computer", primary: "take_control" });
    expect(bannerCopy(byId("run-seats"))).toMatchObject({ mode: "you", text: "You have control · codex paused", actions: ["hand_back", "stop"], primary: "hand_back" });
  });

  it("the cursor label follows the running step", () => {
    expect(cursorLabel(byId("run-recipes"), fixtureSteps("run-recipes"))).toBe("ux-pass · codex clicks Lemon orzo");
    expect(cursorLabel(byId("run-done"), fixtureSteps("run-done"))).toBeNull();
  });

  it("step times, durations and grouping", () => {
    expect(stepTime({ state: "running", durationMs: null })).toBe("now");
    expect(stepTime({ state: "done", durationMs: 1400 })).toBe("1.4s");
    expect(stepTime({ state: "hidden", durationMs: null })).toBe("—");
    expect(formatDuration(41_000)).toBe("41s");
    expect(formatDuration(3_900_000)).toBe("1h 5m");
    const groups = groupByComputer(runs);
    expect(groups.map((group) => group.computerName)).toEqual(["Main computer", "build-server"]);
    expect(groups[1]!.queued.map((run) => run.runId)).toEqual(["run-queued"]);
  });

  it("a panel follows the pinned run, else the newest active one", () => {
    const all = runs.map((ref) => ref.run);
    expect(followedRun(all, "run-done")?.runId).toBe("run-done");
    expect(followedRun(all, null)?.runId).toBe("run-recipes");
    expect(followedRun([], null)).toBeNull();
    expect(runChatId(byId("run-flights"))).toBe("chat-flights");
    expect(runChatId(byId("run-recipes"))).toBeNull();
  });

  it("access lines and error copy stay short and never echo the server", () => {
    expect(accessLine({ computerId: "c", state: "allowed", mode: "risky", windowsInUse: 2, windowCap: 2, signedInSites: [], revision: 0, computerKind: "Starter", queued: 1 })).toBe("Starter · 2/2 windows · 1 queued");
    expect(accessLine({ computerId: "c", state: "denied", mode: "risky", windowsInUse: 0, windowCap: 1, signedInSites: [], revision: 0, online: false })).toBe("1 window · offline");
    expect(actionErrorMessage("take_control", "forbidden")).toBe("Only your signed-in session can do that.");
    expect(actionErrorMessage("stop", "weird_internal_code")).toBe("Couldn't reach that computer. Try again.");
  });
});
