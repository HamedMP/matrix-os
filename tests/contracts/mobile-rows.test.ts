import { describe, expect, it } from "vitest";

import {
  computerCardStatus,
  computerLoadFailed,
  computerDisplayName,
  compactAge,
  filterSummaryStates,
  sessionKindLabel,
  sessionTrailing,
  studioSessionsFromWorkspaces,
  type StudioSession,
  type SummaryState,
} from "../../packages/contracts/src/mobile.js";

const NOW = Date.parse("2026-12-08T18:00:00Z");
const session = (over: Partial<StudioSession> = {}): StudioSession => ({ id: "w:t", computerId: "a:primary", kind: "terminal", name: "fix-ci", status: "working", ...over });

describe("M2.1 Studio rows (Figma 3215:294)", () => {
  it("names the kind on the second line: chat, agent or shell", () => {
    expect(sessionKindLabel(session({ kind: "chat" }))).toBe("chat");
    expect(sessionKindLabel(session({ agent: "claude" }))).toBe("agent");
    expect(sessionKindLabel(session())).toBe("shell");
  });

  it("puts a word in the trailing column only for Needs you, Done, Failed and Offline; otherwise how long ago", () => {
    expect(sessionTrailing(session({ status: "needs_you" }), NOW)).toEqual({ text: "Needs you", tone: "attention" });
    expect(sessionTrailing(session({ status: "done" }), NOW)).toEqual({ text: "Done", tone: "muted" });
    expect(sessionTrailing(session({ status: "failed" }), NOW)).toEqual({ text: "Failed", tone: "danger" });
    expect(sessionTrailing(session({ status: "offline" }), NOW)).toEqual({ text: "Offline", tone: "muted" });
    expect(sessionTrailing(session({ lastActivityAt: NOW - 2 * 60_000 }), NOW)).toEqual({ text: "2m", tone: "muted" });
    expect(sessionTrailing(session({ status: "idle", lastActivityAt: NOW - 3_600_000 }), NOW)).toEqual({ text: "1h", tone: "muted" });
    // No time known: the status word stays, never a blank column.
    expect(sessionTrailing(session(), NOW)).toEqual({ text: "Working", tone: "muted" });
  });

  it("formats compact ages", () => {
    expect(compactAge(NOW - 10_000, NOW)).toBe("now");
    expect(compactAge(NOW + 60_000, NOW)).toBe("now");
    expect(compactAge(NOW - 59 * 60_000, NOW)).toBe("59m");
    expect(compactAge(NOW - 26 * 3_600_000, NOW)).toBe("1d");
  });

  it("reads each tab's last update as the row's activity time", () => {
    const [row] = studioSessionsFromWorkspaces("a:primary", { workspaces: [{ id: "tws_1", tabs: [{ id: "tt_1", name: "dev", status: "running", revision: 1, updatedAt: "2026-12-08T17:58:00Z" }] }] });
    expect(row.lastActivityAt).toBe(NOW - 2 * 60_000);
    const [noTime] = studioSessionsFromWorkspaces("a:primary", { workspaces: [{ id: "tws_1", tabs: [{ id: "tt_1", name: "dev", status: "running", revision: 1, updatedAt: "not a date" }] }] });
    expect(noTime.lastActivityAt).toBeUndefined();
  });

  it("shows a connected computer's dot as online even while it runs work; the caption says how much", () => {
    const state: SummaryState = { kind: "ok", summary: { computerId: "a:primary", running: 7, needsYou: 0, sessions: [], asOf: NOW } };
    expect(computerCardStatus({ availability: "available" }, state)).toBe("online");
  });
});

describe("Studio search", () => {
  const states: Record<string, SummaryState> = {
    "a:primary": { kind: "ok", summary: { computerId: "a:primary", running: 2, needsYou: 0, asOf: NOW, sessions: [
      session({ id: "1", name: "fix-ci", agent: "claude", project: "matrix-os" }),
      session({ id: "2", name: "dev server", project: "site" }),
    ] } },
    "a:mac": { kind: "loading" },
  };

  it("keeps rows whose name, agent or project matches, ignoring case and outer spaces", () => {
    const names = (query: string) => {
      const filtered = filterSummaryStates(states, query)["a:primary"];
      return filtered.kind === "ok" ? filtered.summary.sessions.map((s) => s.name) : [];
    };
    expect(names(" CLAUDE ")).toEqual(["fix-ci"]);
    expect(names("site")).toEqual(["dev server"]);
    expect(names("")).toEqual(["fix-ci", "dev server"]);
    expect(names("nothing")).toEqual([]);
  });

  it("leaves loading and failed computers as they are", () => {
    expect(filterSummaryStates(states, "x")["a:mac"]).toEqual({ kind: "loading" });
  });
});

describe("computer names read the same everywhere (copy pass, visual-copy-studio-shell #1)", () => {
  it("writes Matrix's own computer names in sentence case and keeps names people chose", () => {
    expect(computerDisplayName("Main Computer", "customer")).toBe("Main computer");
    expect(computerDisplayName("Preview Computer", "customer")).toBe("Preview computer");
    expect(computerDisplayName("Additional Computer", "customer")).toBe("Additional computer");
    expect(computerDisplayName("Kiki's Mac Mini", "owned")).toBe("Kiki's Mac Mini");
    expect(computerDisplayName("Build Computer", "self_hosted")).toBe("Build Computer");
  });
});

describe("computerLoadFailed (M2.12, Figma 3216:2452)", () => {
  it("names the computer that failed", () => {
    expect(computerLoadFailed("build-server")).toBe("Couldn't load build-server");
  });
});
