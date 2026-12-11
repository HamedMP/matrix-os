// Detects (Herdr import phase 1, spec 2772 herdr-import.md): Matrix's own or holder
// sessions offered as importable, an owner session missing, Herdr's spaces/tabs grouping
// lost, argv or paths outside home leaving the computer, and one unreadable session
// hiding the others.
import { describe, expect, it } from "vitest";
import {
  discoverHerdrSessions,
  herdrImportTerminal,
  listHerdrImport,
} from "../../packages/terminal-runtime/src/herdr-import.js";
import { herdrTerminalLocationFromLabels, HerdrImportListSchema } from "../../packages/contracts/src/terminal-agent-status.js";

const HOME = "/home/u";
const NOW = 1_796_900_000_000;

// Shaped like `hc get --json` on Hamed's default session (labels written by herdr-app).
const herdrTerminal = {
  address: "t1jb", state: "live", name: null, title: "integration lead",
  created_ms: NOW - 3_600_000, cwd: "/home/u/projects/matrix-os",
  labels: {
    "herdr.space": "spe474ff3ac540877c875fedcb7c2b6d4a", "herdr.tab": "tbad4120267f5e028657acd9119406b8f4",
    where: "matrix-os / retire fast-ci", "herdr.seen": "33",
  },
  status: { state: "working", app: "claude-code" }, status_ms: NOW - 1_000, turn: 34,
  foreground: { pid: 11, name: "claude", argv: ["claude", "--resume", "secret-session"], cwd: "/home/u/projects/matrix-os" },
};

describe("discoverHerdrSessions", () => {
  it("keeps the owner's sessions and drops holders, Matrix's own sessions and junk", () => {
    expect(discoverHerdrSessions([
      "default.sock", "default.holder.3405c245.sock", "work.sock", "matrix.sock", "matrix-dev.sock",
      "matrix-qa.sock", "matrix-qa2.holder.d3729da9.sock", "Bad Name.sock", "notes.txt", "../x.sock",
    ])).toEqual(["default", "work"]);
  });

  it("caps the number of sessions", () => {
    expect(discoverHerdrSessions(Array.from({ length: 40 }, (_, index) => `s${index}.sock`))).toHaveLength(16);
  });
});

describe("herdrImportTerminal", () => {
  it("keeps grouping names separate from the prompt title and leaves ambiguous names unknown", () => {
    const labels = { "herdr.space": "space", "herdr.tab": "tab", where: "work / tools / status" };
    expect(herdrTerminalLocationFromLabels(labels)).toEqual({
      space: { id: "space", name: null }, tab: { id: "tab", name: null },
    });
    expect(herdrImportTerminal({ ...herdrTerminal, labels, title: "owner@host:~" }, { homePath: HOME, observedAtMs: NOW }))
      .toMatchObject({ title: "owner@host:~", space: { id: "space", name: null }, tab: { id: "tab", name: null } });
  });

  it("carries the exact same-core parent and typed subagent records without argv", () => {
    const terminal = herdrImportTerminal({
      ...herdrTerminal, parent: "t12", records: { "worker/1": { state: "blocked", kind: "permission", app: "codex" } },
    }, { homePath: HOME, observedAtMs: NOW });
    expect(terminal).toMatchObject({
      parentAddress: "t12", facts: { records: { "worker/1": { state: "blocked", kind: "permission", app: "codex", atMs: null } } },
    });
    expect(terminal?.facts).not.toHaveProperty("parentKey");
    expect(JSON.stringify(terminal)).not.toContain("secret-session");
    for (const parent of ["ssh/t12", herdrTerminal.address, "../t12", null]) {
      expect(herdrImportTerminal({ ...herdrTerminal, parent }, { homePath: HOME, observedAtMs: NOW })).not.toHaveProperty("parentAddress");
    }
  });

  it("groups by Herdr's space and tab, with their names, and never carries argv", () => {
    const terminal = herdrImportTerminal(herdrTerminal, { homePath: HOME, observedAtMs: NOW });
    expect(terminal).toMatchObject({
      address: "t1jb", name: null, title: "integration lead",
      space: { id: "spe474ff3ac540877c875fedcb7c2b6d4a", name: "matrix-os" },
      tab: { id: "tbad4120267f5e028657acd9119406b8f4", name: "retire fast-ci" },
      cwd: "projects/matrix-os", createdAtMs: NOW - 3_600_000, adopted: false,
      facts: { report: { state: "working", app: "claude-code" }, foreground: { name: "claude", agent: "claude" } },
    });
    expect(JSON.stringify(terminal)).not.toContain("secret-session");
  });

  it("drops paths outside home, bounds owner text, and marks Matrix-adopted terminals", () => {
    const terminal = herdrImportTerminal({
      ...herdrTerminal, cwd: "/etc", title: `x\u001b]0;evil\u0007${"y".repeat(500)}`,
      labels: { ...herdrTerminal.labels, "matrix.owner": "matrix", where: undefined },
      foreground: { ...herdrTerminal.foreground, cwd: "/etc" },
    }, { homePath: HOME, observedAtMs: NOW })!;
    expect(terminal.cwd).toBeNull();
    expect(terminal.title!.length).toBeLessThanOrEqual(120);
    expect(terminal.title).not.toMatch(/[\u0000-\u001f]/);
    expect(terminal.adopted).toBe(true);
    expect(terminal.space).toEqual({ id: "spe474ff3ac540877c875fedcb7c2b6d4a", name: null });
    expect(JSON.stringify(terminal.facts)).not.toContain("/etc");
  });

  it("lists a terminal outside any space without a space, and skips another machine's and malformed ones", () => {
    expect(herdrImportTerminal({ ...herdrTerminal, labels: {} }, { homePath: HOME, observedAtMs: NOW }))
      .toMatchObject({ space: null, tab: null });
    expect(herdrImportTerminal({ ...herdrTerminal, address: "vps/t3" }, { homePath: HOME, observedAtMs: NOW })).toBeNull();
    expect(herdrImportTerminal({ address: 7 }, { homePath: HOME, observedAtMs: NOW })).toBeNull();
  });
});

describe("listHerdrImport", () => {
  it("lists each session separately; an unreadable or slow session is unavailable, not an error", async () => {
    const sessions = await listHerdrImport({
      sessions: ["default", "broken", "slow"],
      homePath: HOME,
      now: () => NOW,
      timeoutMs: 50,
      list: async (session) => {
        if (session === "broken") throw new Error("ECONNREFUSED /run/user/1001/herdr-core/broken.sock");
        if (session === "slow") return new Promise(() => {});
        return { terminals: [herdrTerminal, { address: "vps/t9" }] };
      },
    });
    expect(sessions.map(({ session, status, terminals }) => ({ session, status, count: terminals.length }))).toEqual([
      { session: "default", status: "ready", count: 1 },
      { session: "broken", status: "unavailable", count: 0 },
      { session: "slow", status: "unavailable", count: 0 },
    ]);
    expect(JSON.stringify(sessions)).not.toContain("ECONNREFUSED");
    // What the gateway and every surface parse.
    expect(HerdrImportListSchema.parse(sessions)).toEqual(sessions);
  });

  it("caps terminals per session", async () => {
    const many = Array.from({ length: 600 }, (_, index) => ({ ...herdrTerminal, address: `t${index.toString(36)}` }));
    const [session] = await listHerdrImport({ sessions: ["default"], homePath: HOME, now: () => NOW, list: async () => ({ terminals: many }) });
    expect(session!.terminals).toHaveLength(512);
    expect(session!.truncated).toBe(true);
  });
});

describe("ListHerdrImport over the runtime socket", () => {
  it("answers the owner's sessions when the import is wired, and null when it is off", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { TerminalRuntimeSocketServer } = await import("../../packages/terminal-runtime/src/socket-server.js");
    const { TerminalRuntimeSocketClient } = await import("../../packages/terminal-runtime/src/socket-client.js");
    const dir = await mkdtemp(join(tmpdir(), "matrix-herdr-import-"));
    const listed = await listHerdrImport({ sessions: ["default"], homePath: HOME, now: () => NOW, list: async () => ({ terminals: [herdrTerminal] }) });
    const on = new TerminalRuntimeSocketServer({ socketPath: join(dir, "on.sock"), runtime: {} as never, herdrImport: { list: async () => listed } });
    const off = new TerminalRuntimeSocketServer({ socketPath: join(dir, "off.sock"), runtime: {} as never });
    await on.start();
    await off.start();
    try {
      expect(await new TerminalRuntimeSocketClient({ socketPath: join(dir, "on.sock") }).listHerdrImport()).toEqual(listed);
      expect(await new TerminalRuntimeSocketClient({ socketPath: join(dir, "off.sock") }).listHerdrImport()).toBeNull();
    } finally {
      await on.close();
      await off.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("herdrImportFromEnv", () => {
  it("is wired only with MATRIX_HERDR_IMPORT=1, and lists nothing when the owner has no herdr-core directory", async () => {
    const { herdrImportFromEnv } = await import("../../packages/terminal-runtime/src/herdr-import.js");
    expect(herdrImportFromEnv({ XDG_RUNTIME_DIR: "/nonexistent-run" }, HOME)).toBeUndefined();
    const on = herdrImportFromEnv({ MATRIX_HERDR_IMPORT: "1", XDG_RUNTIME_DIR: "/nonexistent-run" }, HOME);
    await expect(on!.list()).resolves.toEqual([]);
    expect(herdrImportFromEnv({ MATRIX_HERDR_IMPORT: "1", XDG_RUNTIME_DIR: "relative/dir" }, HOME)).toBeUndefined();
  });
});

describe("MATRIX_HERDR_IMPORT_SESSIONS", () => {
  it("limits discovery to the listed sessions, so a shared machine never offers the developer's own", async () => {
    const { herdrImportAllowList } = await import("../../packages/terminal-runtime/src/herdr-import.js");
    const allow = herdrImportAllowList({ MATRIX_HERDR_IMPORT_SESSIONS: "qa-import, ../x" });
    expect([...(allow ?? [])]).toEqual(["qa-import"]);
    expect(discoverHerdrSessions(["default.sock", "qa-import.sock", "work.sock"], allow)).toEqual(["qa-import"]);
    expect(herdrImportAllowList({})).toBeNull();
  });
});
