import { describe, expect, it, vi } from "vitest";
import {
  HERDR_TERMINAL_WORKSPACE_ID,
} from "../../packages/contracts/src/herdr-terminals.js";
import { AppFileRequestSchema } from "@matrix-os/contracts/app-files";
import { TerminalTabClientFrameSchema, TerminalTabServerFrameSchema } from "@matrix-os/contracts";
import {
  APP_OS_ERROR_MESSAGES,
  APP_OS_OPENING_EVENTS,
  APP_OS_OPERATIONS,
  APP_OS_RISKY_SCOPE_NAMES,
  APP_OS_SCOPES,
  APP_OS_SNAPSHOT_MAX_CHUNKS,
  AppOsCallRequestSchema,
  AppOsCallReplySchema,
  AppOsClientFrameSchema,
  AppOsDescriptionSchema,
  AppOsGrantListSchema,
  AppOsGrantRequestSchema,
  AppOsScopeSchema,
  AppOsServerFrameSchema,
  MATRIX_APP_OS_SOURCE,
  MAX_APP_OS_CALL_REQUEST_BYTES,
  MAX_APP_OS_CLIENT_FRAME_BYTES,
  MAX_APP_OS_SEND_BYTES,
  MAX_APP_OS_SNAPSHOT_CHUNK_BYTES,
  MAX_APP_OS_STREAM_BUFFER_BYTES,
  appOsDisplayName,
  appOsFailure,
  appOsScopeSatisfied,
  appOsUtf8Bytes,
  createAppOsChunkAssembler,
  createMatrixAppOs,
  isAppOsRiskyScope,
  requiredAppOsScope,
  type AppOsChunk,
  type AppOsOperationName,
  type AppOsTransport,
  type MatrixAppOs,
} from "@matrix-os/contracts/app-os";
import { DOMAIN_OPERATIONS } from "../../packages/contracts/src/public-api/domains/index";
import { isPublicApiOperationName } from "@matrix-os/contracts/public-api";
/** The ENG-635 App OS API; the public API (spec 2773) adds operations and scopes, tested in tests/public-api. */
const ENG_635_OPERATIONS = ["permissions.request", "kernel.submit", "terminal.tabs.list", "terminal.events", "terminal.tab.attach"];
const ENG_635_SCOPES = [
  "terminal.list", "terminal.observe", "terminal.control", "agents.run", "apps.write", "chats.read", "chats.organize",
  "chats.send", "chats.approve", "chats.delete", "desktop.windows", "desktop.replace", "settings.write",
];

const section87Names = Object.keys(DOMAIN_OPERATIONS).filter(name => /^(?:computeNodes|setupImport)\./.test(name));

const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
const herdrRef = { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId: ref.tabId };
const attach = { ref, mode: "observe", cols: 80, rows: 24 } as const;

describe("App OS scopes", () => {
  it("lets terminal control cover observing, and nothing else cover control", () => {
    expect(appOsScopeSatisfied(["terminal.control"], "terminal.observe")).toBe(true);
    expect(appOsScopeSatisfied(["terminal.observe"], "terminal.control")).toBe(false);
    expect(appOsScopeSatisfied(["terminal.control"], "terminal.list")).toBe(false);
    expect(appOsScopeSatisfied(["terminal.list"], "terminal.list")).toBe(true);
    expect(appOsScopeSatisfied([], "terminal.list")).toBe(false);
    const others = AppOsScopeSchema.options.filter((scope) => scope !== "terminal.control");
    expect(appOsScopeSatisfied(others, "terminal.control")).toBe(false);
  });

  it("keeps each scope in the approved tier and warns for every risky one", () => {
    // Domain scopes (spec 2773 S7) are checked by tests/public-api/bindings.test.ts.
    const tiers = Object.fromEntries(Object.entries(APP_OS_SCOPES).filter(([scope]) => ENG_635_SCOPES.includes(scope)).map(([scope, { tier }]) => [scope, tier]));
    expect(tiers).toEqual({
      "terminal.list": "ordinary", "terminal.observe": "risky", "terminal.control": "risky",
      "chats.read": "ordinary", "chats.organize": "ordinary", "chats.send": "risky",
      "chats.approve": "risky", "chats.delete": "risky",
      "desktop.windows": "ordinary", "desktop.replace": "risky",
      "settings.write": "risky", "agents.run": "risky", "apps.write": "risky",
    });
    for (const { tier, title, warning } of Object.values(APP_OS_SCOPES)) {
      expect(title.trim()).not.toBe("");
      if (tier === "risky") expect(warning.trim()).not.toBe("");
    }
    expect(APP_OS_SCOPES["terminal.control"].warning)
      .toBe("This app will be able to run any command on your Matrix computer, with your full access.");
  });

  it("names exactly the risky scopes", () => {
    expect([...APP_OS_RISKY_SCOPE_NAMES].sort()).toEqual(AppOsScopeSchema.options.filter((scope) => APP_OS_SCOPES[scope].tier === "risky").sort());
  });

  it("tells risky scopes apart", () => {
    expect(AppOsScopeSchema.options.filter(isAppOsRiskyScope)).toEqual(AppOsScopeSchema.options.filter((scope) => APP_OS_SCOPES[scope].tier === "risky"));
  });

  it("refuses unknown scope names", () => {
    expect(AppOsScopeSchema.safeParse("terminal.admin").success).toBe(false);
    expect(AppOsScopeSchema.safeParse("toString").success).toBe(false);
  });
});

describe("App OS operations", () => {
  it("picks the scope of an attach from its mode and fails closed", () => {
    expect(requiredAppOsScope("terminal.tab.attach", attach)).toBe("terminal.observe");
    expect(requiredAppOsScope("terminal.tab.attach", { ...attach, mode: "control" })).toBe("terminal.control");
    for (const input of [undefined, null, {}, { mode: "Observe" }, { mode: ["observe"] }]) {
      expect(requiredAppOsScope("terminal.tab.attach", input)).toBe("terminal.control");
    }
    expect(requiredAppOsScope("terminal.tabs.list", {})).toBe("terminal.list");
    expect(requiredAppOsScope("terminal.events", {})).toBe("terminal.list");
    expect(requiredAppOsScope("kernel.submit", { context: "go" })).toBe("agents.run");
  });

  it("accepts exact inputs and rejects unknown keys", () => {
    const inputs: Record<AppOsOperationName, object> = {
      "kernel.submit": { context: "Summarize today" },
      "permissions.request": { scope: "apps.write" },
      "terminal.tabs.list": {},
      "terminal.events": {},
      "terminal.tab.attach": attach,
    };
    for (const [name, input] of Object.entries(inputs)) {
      const schema = APP_OS_OPERATIONS[name as AppOsOperationName].input;
      expect(schema.safeParse(input).success, name).toBe(true);
      expect(schema.safeParse({ ...input, app: "other" }).success, name).toBe(false);
    }
  });

  it("asks for exactly the risky power a permission request names", () => {
    const { input, output, scope } = APP_OS_OPERATIONS["permissions.request"];
    expect(scope).toBeNull();
    expect(requiredAppOsScope("permissions.request", { scope: "apps.write" })).toBe("apps.write");
    expect(requiredAppOsScope("permissions.request", { scope: "terminal.control" })).toBe("terminal.control");
    expect(input.safeParse({ scope: "chats.read" }).success).toBe(false);
    expect(input.safeParse({ scope: "everything" }).success).toBe(false);
    expect(input.safeParse({ scope: "apps.write", app: "other" }).success).toBe(false);
    expect(() => requiredAppOsScope("permissions.request", {})).toThrow();
    expect(output.parse({ granted: true, scope: "x" })).toEqual({ granted: true });
  });

  it("applies the existing task text limits to kernel.submit", () => {
    const { input } = APP_OS_OPERATIONS["kernel.submit"];
    expect(input.safeParse({ context: "x".repeat(32_000) }).success).toBe(true);
    for (const context of ["", "   ", "x".repeat(32_001), 7]) expect(input.safeParse({ context }).success).toBe(false);
  });

  it("rejects Herdr tabs and out-of-range sizes on attach", () => {
    const { input } = APP_OS_OPERATIONS["terminal.tab.attach"];
    // Well-formed, so the gateway can answer `not_found` instead of `invalid_request`.
    expect(input.safeParse({ ...attach, ref: herdrRef }).success).toBe(true);
    expect(input.safeParse({ ...attach, mode: "write" }).success).toBe(false);
    expect(input.safeParse({ ...attach, cols: 19 }).success).toBe(false);
    expect(input.safeParse({ ...attach, rows: 201 }).success).toBe(false);
    expect(input.safeParse({ ...attach, fromSeq: 0 }).success).toBe(true);
    expect(input.safeParse({ ...attach, fromSeq: -1 }).success).toBe(false);
  });

  it("neither exposes nor rejects fields added inside nested native objects", () => {
    const { event } = APP_OS_OPERATIONS["terminal.tab.attach"];
    expect(event.parse({ type: "canonical-size", canonicalSize: { cols: 80, rows: 24, pixels: 9 } }))
      .toEqual({ type: "canonical-size", canonicalSize: { cols: 80, rows: 24 } });
    const removed = { type: "event", seq: 1, event: { kind: "removed", ref: { ...ref, host: "/run/x" } } };
    expect(APP_OS_OPERATIONS["terminal.events"].event.parse(removed)).toEqual({ type: "event", seq: 1, event: { kind: "removed", ref } });
  });

  it("has no status time, because status changes carry none", () => {
    const tab = { ref, name: "build", state: "live", agentStatus: "working", statusAt: "2026-12-02T10:00:00.000Z" };
    expect(APP_OS_OPERATIONS["terminal.events"].event.parse({ type: "snapshot", seq: 1, tabs: [tab] }))
      .toEqual({ type: "snapshot", seq: 1, tabs: [{ ref, name: "build", state: "live", agentStatus: "working" }] });
  });

  it("projects the tab list to names and status", () => {
    const tab = { ref, name: "build", status: "running", cwd: "projects/x", nativeHost: { path: "/run" } };
    const reply = { workspaces: [{ id: ref.workspaceId, scope: "main", status: "running", revision: 4, tabs: [tab] }], cursor: 1 };
    expect(APP_OS_OPERATIONS["terminal.tabs.list"].output.parse(reply)).toEqual({
      workspaces: [{ id: ref.workspaceId, scope: "main", status: "running", tabs: [{ ref, name: "build", status: "running" }] }],
    });
  });

  it("projects terminal events to metadata", () => {
    const tab = { ref, name: "build", cwd: "projects/x", state: "live", agentStatus: "working", statusMessage: "reading notes" };
    const { event } = APP_OS_OPERATIONS["terminal.events"];
    expect(event.parse({ type: "snapshot", seq: 1, tabs: [tab] }))
      .toEqual({ type: "snapshot", seq: 1, tabs: [{ ref, name: "build", state: "live", agentStatus: "working" }] });
    expect(event.parse({ type: "event", seq: 2, event: { kind: "status", ref, status: "blocked", message: "needs a key" } }))
      .toEqual({ type: "event", seq: 2, event: { kind: "status", ref, status: "blocked" } });
    expect(event.safeParse({ type: "event", seq: 3, event: { kind: "removed", ref: herdrRef } }).success).toBe(false);
    expect(event.safeParse({ type: "attention", seq: 4, tabs: {} }).success).toBe(false);
  });

  it("turns every app frame into a valid native terminal frame", () => {
    const { send } = APP_OS_OPERATIONS["terminal.tab.attach"];
    const frames = [
      { type: "input", data: "ls\r" },
      { type: "binary", dataBase64: "AAEC" },
      { type: "resize", size: { cols: 100, rows: 30 } },
    ];
    for (const frame of frames) {
      const native = { ...send.parse(frame), terminalRef: ref };
      expect(TerminalTabClientFrameSchema.parse(native)).toEqual(native);
    }
    expect(send.parse(frames[2])).toMatchObject({ mode: "soft" });
    for (const frame of [
      { type: "resize", size: { cols: 100, rows: 30 }, mode: "hard" },
      { type: "input", data: "ls", terminalRef: ref },
      { type: "input", data: "" },
      { type: "binary", dataBase64: "not base64" },
      { type: "detach" }, { type: "ping" }, { type: "scroll-to", line: 1 },
    ]) expect(send.safeParse(frame).success, JSON.stringify(frame)).toBe(false);
  });

  it("projects native terminal output without internal fields", () => {
    const { event } = APP_OS_OPERATIONS["terminal.tab.attach"];
    const size = { cols: 80, rows: 24 };
    const base = { terminalRef: ref, revision: 9 };
    const cases: [object, object][] = [
      [{ type: "attached", canonicalSize: size, nextSeq: 4, capabilities: ["binary-input-v1"], ownership: "writer", leaseEpoch: 2 },
        { type: "attached", canonicalSize: size, nextSeq: 4, ownership: "writer" }],
      [{ type: "snapshot", canonicalSize: size, seq: 3, ansi: "\u001b[1mé", viewport: { top: 0, rows: 24 }, presentationRevision: 1 },
        { type: "snapshot", canonicalSize: size, seq: 3, ansi: "\u001b[1mé", viewport: { top: 0, rows: 24 }, presentationRevision: 1 }],
      [{ type: "output", seq: 4, data: "ok" }, { type: "output", seq: 4, data: "ok" }],
      [{ type: "replay-start", fromSeq: 1 }, { type: "replay-start", fromSeq: 1 }],
      [{ type: "replay-evicted", fromSeq: 1, nextSeq: 5 }, { type: "replay-evicted", fromSeq: 1, nextSeq: 5 }],
      [{ type: "replay-gap", fromSeq: 1, nextSeq: 5 }, { type: "replay-gap", fromSeq: 1, nextSeq: 5 }],
      [{ type: "replay-end", nextSeq: 5, toSeq: 4 }, { type: "replay-end", nextSeq: 5, toSeq: 4 }],
      [{ type: "canonical-size", canonicalSize: size }, { type: "canonical-size", canonicalSize: size }],
      [{ type: "exit", exitCode: 0 }, { type: "exit", exitCode: 0 }],
    ];
    for (const [native, projected] of cases) {
      expect(event.parse(TerminalTabServerFrameSchema.parse({ ...base, ...native }))).toEqual(projected);
    }
    expect(event.parse(TerminalTabServerFrameSchema.parse({ type: "lease-revoked", terminalRef: ref, epoch: 2 })))
      .toEqual({ type: "lease-revoked" });
    expect(event.safeParse({ type: "error", code: "attach_failed", message: "Shell attach failed" }).success).toBe(false);
    // Whatever text a producer attaches, an app sees only the fixed message of the code.
    expect(event.parse({ type: "error", code: "unavailable", message: "connect ECONNREFUSED /run/zellij" }))
      .toEqual({ type: "error", code: "unavailable", message: APP_OS_ERROR_MESSAGES.unavailable });
  });
});

describe("App OS protocol", () => {
  it("accepts every registered operation name on its call or stream transport", () => {
    for (const [operation, { kind }] of Object.entries(APP_OS_OPERATIONS)) {
      const request = kind === "call"
        ? AppOsCallRequestSchema.safeParse({ app: "my-app", operation, input: {}, installation: "a".repeat(64) })
        : AppOsClientFrameSchema.safeParse({ type: "open", id: "s1", operation, input: {} });
      expect(request.success, operation).toBe(true);
    }
  });

  it("uses the same bounded domain grammar for call requests and stream-open frames", () => {
    expect(section87Names).toContain("computeNodes.list");
    expect(section87Names).toContain("setupImport.scan");
    const valid = [...section87Names, "agents.waitGraph.get", "browser.runs.handBack", "a." + "b".repeat(126)];
    const invalid = ["computeNodesExtra.list", "SetupImport.scan", "computeNodes.List", "newRoot.scan", "a..b", "a." + "b".repeat(127)];
    for (const [expected, names] of [[true, valid], [false, invalid]] as const) {
      for (const operation of names) {
        expect(AppOsCallRequestSchema.safeParse({ app: "my-app", operation, input: {}, installation: "a".repeat(64) }).success, operation).toBe(expected);
        expect(AppOsClientFrameSchema.safeParse({ type: "open", id: "s1", operation, input: {} }).success, operation).toBe(expected);
      }
    }
  });

  it("bounds calls, replies and grants", () => {
    const installation = "a".repeat(64);
    expect(AppOsCallRequestSchema.safeParse({ app: "my-app", operation: "terminal.tabs.list", input: {}, installation }).success).toBe(true);
    // Only `os.describe` runs before a host knows the installation it loaded.
    expect(AppOsCallRequestSchema.safeParse({ app: "my-app", operation: "os.describe", input: {} }).success).toBe(true);
    expect(AppOsDescriptionSchema.parse({ version: 1, operations: [], installation })).toEqual({ version: 1, operations: [], installation });
    for (const request of [
      { app: "my-app", operation: "terminal.tabs.list", input: {} },
      { app: "my-app", operation: "terminal.tabs.list", input: {}, installation: "1:2" },
      { app: "../x", operation: "terminal.tabs.list", input: {}, installation },
      { app: "my-app", operation: "Terminal/../x", input: {}, installation },
      { app: "my-app", operation: "terminal.tabs.list", input: {}, installation, scope: "terminal.control" },
    ]) expect(AppOsCallRequestSchema.safeParse(request).success).toBe(false);
    expect(AppOsCallReplySchema.parse(appOsFailure("undeclared", "terminal.control"))).toEqual({
      ok: false, error: { code: "undeclared", message: APP_OS_ERROR_MESSAGES.undeclared, scope: "terminal.control" },
    });
    expect(AppOsGrantRequestSchema.safeParse({ app: "my-app", scope: "everything" }).success).toBe(false);
    const entry = { app: "my-app", name: "My App", scopes: ["terminal.control"] };
    expect(AppOsGrantListSchema.safeParse({ apps: Array(256).fill(entry) }).success).toBe(true);
    expect(AppOsGrantListSchema.safeParse({ apps: Array(257).fill(entry) }).success).toBe(false);
  });

  it("accepts only known stream frames", () => {
    for (const frame of [
      { type: "open", id: "s1", operation: "terminal.events", input: {} },
      { type: "data", id: "s1", frame: { type: "input", data: "x" } },
      { type: "close", id: "s1" }, { type: "ping" },
    ]) {
      expect(AppOsClientFrameSchema.safeParse(frame).success).toBe(true);
      expect(AppOsClientFrameSchema.safeParse({ ...frame, app: "other" }).success).toBe(false);
    }
    for (const frame of [
      { type: "ready" }, { type: "opened", id: "s1" }, { type: "event", id: "s1", event: { type: "x" } },
      { type: "chunk", id: "s1", seq: 0, index: 0, total: 2, data: "{" },
      { type: "closed", id: "s1", reason: "overflow" }, { type: "closed", id: "s1", reason: "conflict" },
      { type: "error", id: "s1", error: appOsFailure("busy").error }, { type: "pong" },
    ]) expect(AppOsServerFrameSchema.safeParse(frame).success, frame.type).toBe(true);
    expect(AppOsServerFrameSchema.safeParse({ type: "closed", id: "s1", reason: "ECONNREFUSED 10.0.0.1" }).success).toBe(false);
    expect(AppOsClientFrameSchema.safeParse({ type: "close", id: "x".repeat(65) }).success).toBe(false);
  });

  it("counts UTF-8 bytes like the platform encoder", () => {
    for (const text of ["", "abc", "é", "漢字", "😀", "a\ud83d", "\ude00b"]) {
      expect(appOsUtf8Bytes(text)).toBe(new TextEncoder().encode(text).byteLength);
    }
  });
});

describe("App OS approvals", () => {
  const installation = "a".repeat(64);
  it("binds a grant to the installation that needed it", () => {
    const reply = appOsFailure("approval_required", "terminal.control", installation);
    expect(AppOsCallReplySchema.parse(reply)).toEqual({ ok: false, error: {
      code: "approval_required", message: APP_OS_ERROR_MESSAGES.approval_required, scope: "terminal.control", installation,
    } });
    const grant = { app: "term", scope: "terminal.control" };
    expect(AppOsGrantRequestSchema.parse({ ...grant, installation })).toEqual({ ...grant, installation });
    expect(AppOsGrantRequestSchema.safeParse(grant).success).toBe(false);
    expect(AppOsGrantRequestSchema.safeParse({ ...grant, installation: "123:456" }).success).toBe(false);
  });

  it("refuses an approval challenge a host could not act on", () => {
    const error = { code: "approval_required", message: "x", scope: "terminal.control", installation };
    expect(AppOsCallReplySchema.safeParse({ ok: false, error }).success).toBe(true);
    for (const missing of ["scope", "installation"] as const) {
      const { [missing]: _dropped, ...rest } = error;
      expect(AppOsCallReplySchema.safeParse({ ok: false, error: rest }).success, missing).toBe(false);
      expect(AppOsServerFrameSchema.safeParse({ type: "error", id: "s1", error: rest }).success, missing).toBe(false);
    }
  });

  it("gives every valid manifest name a listable display name", () => {
    expect(appOsDisplayName("My App", "my-app")).toBe("My App");
    expect(appOsDisplayName("  \n ", "my-app")).toBe("my-app");
    expect(appOsDisplayName("Pay\u202eroll\u0000\nBot", "x")).toBe("Pay roll Bot");
    const long = appOsDisplayName("😀".repeat(400), "my-app");
    expect(long).toBe("😀".repeat(128));
    for (const name of [long, "My App"]) {
      expect(AppOsGrantListSchema.safeParse({ apps: [{ app: "my-app", name, scopes: [] }] }).success).toBe(true);
    }
  });

  it("describes an app by a name that is safe to show, and by no other", () => {
    const named = (name: unknown) => AppOsDescriptionSchema.safeParse({ version: 1, operations: [], installation, name }).success;
    for (const name of ["My App", appOsDisplayName("😀".repeat(400), "my-app")]) expect(named(name)).toBe(true);
    for (const name of ["", " ", "x".repeat(257), "Pay\u202eroll", "Two\nlines", "\u0000", 1]) expect(named(name), JSON.stringify(name)).toBe(false);
  });

  it("asks only about risky scopes", () => {
    const error = { code: "approval_required", message: "x", scope: "terminal.list", installation };
    expect(AppOsCallReplySchema.safeParse({ ok: false, error }).success).toBe(false);
    expect(AppOsServerFrameSchema.safeParse({ type: "error", id: "s1", error }).success).toBe(false);
    expect(AppOsGrantRequestSchema.safeParse({ app: "term", scope: "terminal.list", installation }).success).toBe(false);
  });

  it("never carries a producer's own error text", () => {
    const error = { code: "unavailable", message: "connect ECONNREFUSED /run/zellij" };
    const fixed = { code: "unavailable", message: APP_OS_ERROR_MESSAGES.unavailable };
    expect(AppOsCallReplySchema.parse({ ok: false, error })).toEqual({ ok: false, error: fixed });
    expect(AppOsServerFrameSchema.parse({ type: "error", id: "s1", error })).toEqual({ type: "error", id: "s1", error: fixed });
  });
});

describe("App file requests", () => {
  it("can name the installation a host loaded, and stays valid without it", () => {
    const request = { app: "my-app", input: { kind: "files.mkdir", path: "apps/x" } };
    const installation = "a".repeat(64);
    expect(AppFileRequestSchema.parse(request)).toEqual(request);
    expect(AppFileRequestSchema.parse({ ...request, installation })).toEqual({ ...request, installation });
    expect(AppFileRequestSchema.safeParse({ ...request, installation: "1:2" }).success).toBe(false);
  });
});

describe("App OS snapshot chunks", () => {
  const event = { type: "snapshot", ansi: "\u001b[31m漢字😀é" };
  const text = JSON.stringify(event);
  const chunks = (seq = 1, pieces = [text.slice(0, 20), text.slice(20, 30), text.slice(30)]): AppOsChunk[] =>
    pieces.map((data, index) => ({ type: "chunk", id: "s1", seq, index, total: pieces.length, data }));

  it("rebuilds the exact event, even when a split falls inside a character", () => {
    const emoji = text.indexOf("\ud83d");
    const assembler = createAppOsChunkAssembler("s1");
    const split = chunks(1, [text.slice(0, emoji + 1), text.slice(emoji + 1)]);
    expect(assembler.push(split[0]!)).toEqual({ done: false });
    expect(assembler.push(split[1]!)).toEqual({ done: true, event });
    for (const chunk of chunks(2).slice(0, 2)) assembler.push(chunk);
    expect(assembler.push(chunks(2)[2]!)).toEqual({ done: true, event });
  });

  it("rejects gaps, duplicates, interleaving and changed totals", () => {
    const [first, second, third] = chunks() as [AppOsChunk, AppOsChunk, AppOsChunk];
    const bad: AppOsChunk[][] = [
      [second], [first, third], [first, first], [first, second, second],
      [first, { ...second, seq: 2 }], [first, { ...second, total: 4 }], [first, chunks(2)[0]!],
    ];
    for (const sequence of bad) {
      const assembler = createAppOsChunkAssembler("s1");
      for (const chunk of sequence.slice(0, -1)) assembler.push(chunk);
      expect(() => assembler.push(sequence.at(-1)!)).toThrow("Invalid snapshot chunk");
      expect(assembler.push(first)).toEqual({ done: false });
    }
  });

  it("rejects a chunk of another stream, first or later", () => {
    const [first, second] = chunks() as [AppOsChunk, AppOsChunk];
    expect(() => createAppOsChunkAssembler("s1").push({ ...first, id: "s2" })).toThrow("Invalid snapshot chunk");
    const assembler = createAppOsChunkAssembler("s1");
    assembler.push(first);
    expect(() => assembler.push({ ...second, id: "s2" })).toThrow("Invalid snapshot chunk");
  });

  it("rejects an event that was already delivered", () => {
    const assembler = createAppOsChunkAssembler("s1");
    const single = chunks(5, [text])[0]!;
    expect(assembler.push(single)).toEqual({ done: true, event });
    expect(() => assembler.push(single)).toThrow("Invalid snapshot chunk");
    expect(() => assembler.push(chunks(4)[0]!)).toThrow("Invalid snapshot chunk");
    expect(assembler.push(chunks(6, [text])[0]!)).toEqual({ done: true, event });
  });

  it("rejects totals and chunks over the limits", () => {
    const [first] = chunks() as [AppOsChunk];
    const over = [
      { ...first, total: APP_OS_SNAPSHOT_MAX_CHUNKS + 1 },
      { ...first, total: 0 },
      { ...first, data: "é".repeat(MAX_APP_OS_SNAPSHOT_CHUNK_BYTES / 2 + 1) },
    ];
    for (const chunk of over) {
      expect(() => createAppOsChunkAssembler("s1").push(chunk)).toThrow("Invalid snapshot chunk");
      expect(AppOsServerFrameSchema.safeParse(chunk).success).toBe(false);
    }
    expect(createAppOsChunkAssembler("s1").push({ ...first, total: APP_OS_SNAPSHOT_MAX_CHUNKS })).toEqual({ done: false });
  });

  it("rejects text that is not JSON", () => {
    expect(() => createAppOsChunkAssembler("s1").push({ ...chunks()[0]!, total: 1, data: "{" })).toThrow("Invalid snapshot chunk");
  });
});

/** Runs the page script where only the language itself exists: no DOM, TextEncoder or module loader. */
async function pageScriptFactory(): Promise<typeof createMatrixAppOs> {
  const { createContext, runInContext } = await import("node:vm");
  const context = createContext({ console, setTimeout });
  const evaluate = runInContext(
    `"use strict"; ${MATRIX_APP_OS_SOURCE}; createMatrixAppOs`, context) as typeof createMatrixAppOs;
  return evaluate;
}

/** A new stream first delivers what it held while opening. After that, events arrive as the host sends them. */
const caughtUp = () => new Promise((resolve) => setTimeout(resolve, 5));
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe.each([
  ["createMatrixAppOs", async () => createMatrixAppOs],
  ["MATRIX_APP_OS_SOURCE", pageScriptFactory],
] as const)("app-facing client: %s", (_name, load) => {
  type Handlers = Parameters<AppOsTransport["open"]>[2];
  async function setup(overrides: Partial<AppOsTransport> = {}) {
    const state = { handlers: undefined as Handlers | undefined, send: vi.fn(), close: vi.fn() };
    const transport = {
      describe: vi.fn(async (): Promise<unknown> => ({ version: 1, operations: [] })),
      call: vi.fn(async () => ({ ok: true as const, result: { workspaces: [] } as unknown })),
      open: vi.fn(async (_operation: string, _input: unknown, handlers: Handlers) => {
        state.handlers = handlers;
        return { send: state.send, close: state.close };
      }),
      ...overrides,
    } as AppOsTransport;
    const matrix: MatrixAppOs = (await load())(transport);
    return { matrix, transport, state };
  }
  const failure = async (run: () => unknown) => {
    try { await run(); }
    catch (error) {
      const { name, code, message, scope } = error as Record<string, unknown>;
      return { name, code, message, ...(scope === undefined ? {} : { scope }) };
    }
    throw new Error("Expected a failure");
  };
  const fails = (code: keyof typeof APP_OS_ERROR_MESSAGES) => ({ name: "AppOsError", code, message: APP_OS_ERROR_MESSAGES[code] });

  it("reports every known operation, defaulting to unavailable", async () => {
    const all = Object.keys(APP_OS_OPERATIONS).filter((name) => name !== "kernel.submit").sort();
    const states = async (describeReply: () => Promise<unknown>) => {
      const { matrix } = await setup({ describe: describeReply as AppOsTransport["describe"] });
      const description = AppOsDescriptionSchema.parse(plain(await matrix.os.describe()));
      expect(description.operations.map(({ name }) => name).sort()).toEqual(all);
      return Object.fromEntries(description.operations.map(({ name, state }) => [name, state]));
    };
    const unavailable = Object.fromEntries(all.map((name) => [name, "unavailable"]));
    expect(await states(async () => ({ version: 1, operations: [
      { name: "terminal.tabs.list", state: "available" }, { name: "terminal.tab.attach", state: "needs_approval" },
      { name: "terminal.events", state: "root" }, { name: "os.made_up", state: "available" }, null,
    ] }))).toEqual({ ...unavailable, "terminal.tabs.list": "available", "terminal.tab.attach": "needs_approval" });
    expect(await states(async () => { throw new Error("404 at http://10.0.0.1"); })).toEqual(unavailable);
    expect(await states(async () => null)).toEqual(unavailable);
  });

  it("forwards the declared Compute and Import wire names and preserves the host's decision", async () => {
    const call = vi.fn(async () => appOsFailure("denied"));
    const { matrix } = await setup({ call });
    expect(section87Names).toContain("computeNodes.enrollments.decide");
    expect(section87Names).toContain("setupImport.runs.apply");
    for (const name of section87Names) {
      expect(await failure(() => matrix.os.dynamic.call(name, {})), name).toEqual(fails("denied"));
      expect(call).toHaveBeenLastCalledWith(name, {});
    }
  });

  it("calls by name and through the generated helper", async () => {
    const { matrix, transport } = await setup();
    expect(plain(await matrix.os.call("terminal.tabs.list", {}))).toEqual({ workspaces: [] });
    expect(plain(await matrix.terminal.tabs.list())).toEqual({ workspaces: [] });
    expect(plain(vi.mocked(transport.call).mock.calls)).toEqual([["terminal.tabs.list", {}], ["terminal.tabs.list", {}]]);
  });

  it("rejects with a code and a generic message only", async () => {
    const replies: [() => Promise<unknown>, object][] = [
      [async () => ({ ok: false, error: { code: "undeclared", message: "/home/x leaked" } }), fails("undeclared")],
      [async () => appOsFailure("approval_required", "terminal.control", "a".repeat(64)), { ...fails("approval_required"), scope: "terminal.control" }],
      [async () => ({ ok: false, error: { code: "toString", message: "x" } }), fails("unavailable")],
      [async () => ({ ok: false }), fails("unavailable")],
      [async () => ({ ok: true }), fails("unavailable")],
      [async () => ({ ok: 1, result: 1 }), fails("unavailable")],
      [async () => undefined, fails("unavailable")],
      [async () => { throw new Error("connect ECONNREFUSED 127.0.0.1"); }, fails("unavailable")],
      // A host boundary that keeps only the message still yields the code.
      [async () => { throw new Error(APP_OS_ERROR_MESSAGES.denied); }, fails("denied")],
    ];
    for (const [call, expected] of replies) {
      const { matrix } = await setup({ call: call as AppOsTransport["call"] });
      expect(await failure(() => matrix.terminal.tabs.list())).toEqual(expected);
    }
  });

  it("refuses oversized and non-JSON input before it reaches the host", async () => {
    const { matrix, transport, state } = await setup();
    const call = matrix.os.call as (name: string, input: unknown) => Promise<unknown>;
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    expect(await failure(() => call("future.call", { context: "é".repeat(MAX_APP_OS_CALL_REQUEST_BYTES / 2) }))).toEqual(fails("too_large"));
    expect(await failure(() => call("future.call", cyclic))).toEqual(fails("invalid_request"));
    expect(await failure(() => call("", {}))).toEqual(fails("invalid_request"));
    expect(transport.call).not.toHaveBeenCalled();
    const tab = await matrix.terminal.tab.attach(attach, {});
    expect(await failure(() => tab.send({ type: "input", data: "é".repeat(MAX_APP_OS_CLIENT_FRAME_BYTES / 2) }))).toEqual(fails("too_large"));
    expect(state.send).not.toHaveBeenCalled();
  });

  it("streams events, sends frames and closes once", async () => {
    const { matrix, transport, state } = await setup();
    const onEvent = vi.fn(); const onClose = vi.fn();
    const tab = await matrix.os.subscribe("terminal.tab.attach", attach, { onEvent, onClose });
    expect(plain(vi.mocked(transport.open).mock.calls[0]!.slice(0, 2))).toEqual(["terminal.tab.attach", attach]);
    await caughtUp();
    state.handlers!.onEvent({ type: "output", seq: 1, data: "ok" });
    expect(onEvent.mock.calls).toEqual([[{ type: "output", seq: 1, data: "ok" }]]);
    tab.send({ type: "input", data: "ls\r" });
    expect(plain(state.send.mock.calls)).toEqual([[{ type: "input", data: "ls\r" }]]);
    tab.close(); tab.close();
    state.handlers!.onClose("closed");
    state.handlers!.onEvent({ type: "output", seq: 2, data: "late" });
    expect(state.close).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onClose.mock.calls).toEqual([["closed"]]);
    expect(await failure(() => tab.send({ type: "input", data: "x" }))).toEqual(fails("unavailable"));
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it("ends the stream alike when the transport cannot send, now or later", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const send of [() => { throw new Error("socket at 10.0.0.1 is gone"); }, async () => { throw new Error("socket at 10.0.0.1 is gone"); }]) {
      const { matrix, state } = await setup();
      const onClose = vi.fn();
      state.send.mockImplementation(send);
      const tab = await matrix.terminal.tab.attach(attach, { onClose });
      expect(() => tab.send({ type: "input", data: "x" })).not.toThrow();
      await vi.waitFor(() => { expect(onClose.mock.calls).toEqual([["unavailable"]]); });
      expect(state.close).toHaveBeenCalledTimes(1);
      expect(await failure(() => tab.send({ type: "input", data: "x" }))).toEqual(fails("unavailable"));
    }
    expect(JSON.stringify(warn.mock.calls)).not.toContain("10.0.0.1");
    warn.mockRestore();
  });

  it("refuses names the wire would refuse before using the transport", async () => {
    const { matrix, transport } = await setup();
    const os = matrix.os as unknown as { call(name: string): Promise<unknown>; subscribe(name: string, input: object): Promise<unknown> };
    // The host's own calls: `os.describe` names the installation, and `kernel.submit` only admits generate() and navigate().
    for (const name of [`a.${"b".repeat(127)}`, "toString", "Kernel.submit", "myDomain.list", "agents.WaitGraph.get", "a..b", "a.b\n", "os.describe", "os.anything", "kernel.submit"]) {
      expect(await failure(() => os.call(name)), name.slice(0, 20)).toEqual(fails("invalid_request"));
      expect(await failure(() => os.subscribe(name, {})), name.slice(0, 20)).toEqual(fails("invalid_request"));
    }
    expect(transport.call).not.toHaveBeenCalled();
    expect(transport.open).not.toHaveBeenCalled();
  });

  it("gives an app only known close reasons", async () => {
    for (const [reason, seen] of [["conflict", "conflict"], ["overflow", "overflow"], ["ECONNRESET 10.0.0.1", "unavailable"], ["toString", "unavailable"]] as const) {
      const { matrix, state } = await setup();
      const onClose = vi.fn();
      await matrix.terminal.events({}, { onClose });
      state.handlers!.onClose(reason);
      await vi.waitFor(() => { expect(onClose.mock.calls).toEqual([[seen]]); });
    }
  });

  it("does not give an app the installation of an approval", async () => {
    const { matrix } = await setup({ call: async () => appOsFailure("approval_required", "agents.run", "a".repeat(64)) });
    const error = await matrix.os.call("terminal.tabs.list").then(() => null, (reason: unknown) => reason);
    expect(Object.keys(error as object)).not.toContain("installation");
  });

  it("handles an app callback that rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { matrix, state } = await setup();
      await matrix.terminal.events({}, { onEvent: async () => { throw new Error("app bug"); }, onClose: async () => { throw new Error("app bug"); } });
      state.handlers!.onEvent({ type: "missed", seq: 1 });
      state.handlers!.onClose("ended");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally { process.off("unhandledRejection", unhandled); warn.mockRestore(); }
  });

  it("sends the input as it was when the app called", async () => {
    const { matrix, transport } = await setup();
    const request: { scope: "apps.write" | "agents.run" } = { scope: "apps.write" };
    const pending = matrix.os.call("permissions.request", request);
    request.scope = "agents.run";
    await pending;
    const target = { ...attach, cols: 80 };
    const opening = matrix.terminal.tab.attach(target, {});
    Object.assign(target, { cols: 200 });
    await opening;
    expect(plain(vi.mocked(transport.call).mock.calls)).toEqual([["permissions.request", { scope: "apps.write" }]]);
    expect(plain(vi.mocked(transport.open).mock.calls[0]![1])).toMatchObject({ cols: 80 });
  });

  it("opens and closes on the transport in the order the app asked", async () => {
    const order: string[] = [];
    const { matrix, transport, state } = await setup();
    const old = await matrix.terminal.tab.attach(attach, {});
    state.close.mockImplementation(() => { order.push("close"); });
    vi.mocked(transport.open).mockImplementationOnce(async () => { order.push("open"); return { send: vi.fn(), close: vi.fn() }; });
    const opening = matrix.terminal.tab.attach(attach, {});
    old.close();
    await opening;
    expect(order).toEqual(["open", "close"]);
  });

  it("accepts exactly the published payload sizes", async () => {
    const { matrix, state } = await setup();
    const tab = await matrix.terminal.tab.attach(attach, {});
    const frame = (bytes: number) => ({ type: "input" as const, data: "x".repeat(bytes - JSON.stringify({ type: "input", data: "" }).length) });
    tab.send(frame(MAX_APP_OS_SEND_BYTES));
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(await failure(() => tab.send(frame(MAX_APP_OS_SEND_BYTES + 1)))).toEqual(fails("too_large"));
    const wire = JSON.stringify({ type: "data", id: "i".repeat(64), frame: frame(MAX_APP_OS_SEND_BYTES) });
    expect(appOsUtf8Bytes(wire)).toBeLessThanOrEqual(MAX_APP_OS_CLIENT_FRAME_BYTES);
  });

  it("closes the transport before it tells the app, so a replacement can open at the limit", async () => {
    const order: string[] = [];
    const { matrix, state } = await setup();
    state.close.mockImplementation(() => { order.push("transport"); });
    const tab = await matrix.terminal.tab.attach(attach, { onClose: () => { order.push("app"); tab.close(); } });
    tab.close();
    expect(order).toEqual(["transport", "app"]);
  });

  it("waits for an asynchronous close before it tells the app", async () => {
    const { matrix, state } = await setup();
    const onClose = vi.fn(); const onEvent = vi.fn();
    let released = () => {};
    state.close.mockImplementation(() => new Promise<void>((resolve) => { released = resolve; }));
    const tab = await matrix.terminal.tab.attach(attach, { onClose, onEvent });
    tab.close();
    state.handlers!.onEvent({ type: "exit", exitCode: 0 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(onClose).not.toHaveBeenCalled();
    expect(await failure(() => tab.send({ type: "input", data: "x" }))).toEqual(fails("unavailable"));
    released();
    await vi.waitFor(() => { expect(onClose.mock.calls).toEqual([["closed"]]); });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("handles a transport whose send or close rejects later", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { matrix, state } = await setup();
      state.send.mockImplementation(async () => { throw new Error("pipe /run/x is gone"); });
      state.close.mockImplementation(async () => { throw new Error("pipe /run/x is gone"); });
      const onClose = vi.fn();
      const tab = await matrix.terminal.tab.attach(attach, { onClose });
      tab.send({ type: "input", data: "x" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(onClose.mock.calls).toEqual([["unavailable"]]);
      expect(state.close).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("/run/x");
    } finally { process.off("unhandledRejection", unhandled); warn.mockRestore(); }
  });

  it("does not show an app why closing a stream failed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { matrix, state } = await setup();
    const onClose = vi.fn();
    state.close.mockImplementationOnce(() => { throw new Error("socket at 10.0.0.1 is gone"); });
    const tab = await matrix.terminal.tab.attach(attach, { onClose });
    expect(() => tab.close()).not.toThrow();
    expect(onClose.mock.calls).toEqual([["closed"]]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("10.0.0.1");
    warn.mockRestore();
  });

  it("reports a host close once and keeps running when an app handler throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { matrix, state } = await setup();
    const onEvent = vi.fn(() => { throw new Error("app bug"); }); const onClose = vi.fn();
    await matrix.terminal.events({}, { onEvent, onClose });
    await caughtUp();
    expect(() => state.handlers!.onEvent({ type: "missed", seq: 1 })).not.toThrow();
    state.handlers!.onEvent({ type: "missed", seq: 2 });
    state.handlers!.onClose("overflow"); state.handlers!.onClose("unavailable");
    expect(onEvent).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => { expect(onClose.mock.calls).toEqual([["overflow"]]); });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("rejects a subscription whose stream failed while it was opening", async () => {
    for (const [reason, code] of [["denied", "denied"], ["conflict", "conflict"], ["overflow", "unavailable"], ["x", "unavailable"]] as const) {
      const onClose = vi.fn();
      const close = vi.fn();
      const { matrix } = await setup({ open: async (_name: string, _input: unknown, handlers: Handlers) => {
        handlers.onClose(reason);
        return { send: vi.fn(), close };
      } });
      expect(await failure(() => matrix.terminal.tab.attach(attach, { onClose }))).toEqual(fails(code));
      expect(onClose).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    }
  });

  it("delivers a stream that opened and finished before the app had it", async () => {
    const order: unknown[] = []; const close = vi.fn(); const send = vi.fn();
    const { matrix } = await setup({ open: async (_name: string, _input: unknown, handlers: Handlers) => {
      handlers.onEvent({ type: "output", seq: 1, data: "a" });
      handlers.onEvent({ type: "exit", exitCode: 0 });
      handlers.onClose("ended");
      handlers.onEvent({ type: "output", seq: 2, data: "late" });
      return { send, close };
    } });
    const tab = await matrix.terminal.tab.attach(attach, {
      onEvent: (frame) => { order.push(frame.type); }, onClose: (reason) => { order.push(reason); },
    });
    order.push("handed");
    expect(await failure(() => tab.send({ type: "input", data: "x" }))).toEqual(fails("unavailable"));
    await vi.waitFor(() => { expect(order).toEqual(["handed", "output", "exit", "ended"]); });
    tab.close();
    expect(close).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(order).toHaveLength(4);
    // A refused open is a failure, whatever the host said about it before.
    const refused = await setup({ open: async (_name: string, _input: unknown, handlers: Handlers) => {
      handlers.onClose("ended");
      throw Object.assign(new Error("x"), { code: "denied" });
    } });
    expect(await failure(() => refused.matrix.terminal.tab.attach(attach, {}))).toEqual(fails("denied"));
  });

  it("releases the transport once after an overflow of its own, and not after a host close", async () => {
    for (const [act, reason, releases] of [["none", "overflow", 1], ["app", "closed", 1], ["host", "overflow", 0], ["both", "closed", 0]] as const) {
      const { matrix, state } = await setup();
      const onEvent = vi.fn(); const onClose = vi.fn();
      const tab = await matrix.terminal.tab.attach(attach, { onEvent, onClose });
      for (let seq = 0; seq <= APP_OS_OPENING_EVENTS; seq++) state.handlers!.onEvent({ type: "output", seq, data: "a" });
      if (act === "host" || act === "both") state.handlers!.onClose("unavailable");
      if (act === "app" || act === "both") tab.close();
      await caughtUp();
      tab.close();
      expect(state.close, act).toHaveBeenCalledTimes(releases);
      expect(onClose.mock.calls, act).toEqual([[reason]]);
      expect(onEvent, act).not.toHaveBeenCalled();
    }
    // A send that fails after the host closed has nothing left to release.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { matrix, state } = await setup();
    const tab = await matrix.terminal.tab.attach(attach, {});
    state.send.mockImplementation(async () => { throw new Error("gone"); });
    tab.send({ type: "input", data: "x" });
    state.handlers!.onClose("ended");
    await caughtUp();
    expect(state.close).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps a queued host close and the events before it when a send fails after that", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const fails of ["at once", "later"]) {
      for (const reason of ["ended", "denied", "conflict"]) {
        const { matrix, state } = await setup();
        const order: unknown[] = [];
        const tab = await matrix.terminal.tab.attach(attach, {
          onEvent: (frame) => { order.push(frame.type); }, onClose: (closed) => { order.push(closed); },
        });
        state.handlers!.onEvent({ type: "output", seq: 1, data: "last words" });
        state.send.mockImplementation((() => {
          state.handlers!.onClose(reason);
          if (fails === "at once") throw new Error("gone");
          return Promise.reject(new Error("gone"));
        }) as never);
        tab.send({ type: "input", data: "x" });
        await caughtUp();
        expect(order, `${fails} ${reason}`).toEqual(["output", reason]);
        expect(state.close).not.toHaveBeenCalled();
      }
    }
    warn.mockRestore();
  });

  it("bounds what it holds while opening by bytes, beside one snapshot", async () => {
    const output = (bytes: number) => ({ type: "output", seq: 1, data: "\u20ac".repeat(bytes / 3) });
    const snapshot = (ansi: string) => ({ type: "snapshot", seq: 1, ansi });
    const half = MAX_APP_OS_STREAM_BUFFER_BYTES / 2;
    const large = snapshot("x".repeat(2 * MAX_APP_OS_STREAM_BUFFER_BYTES));
    const opening = async (events: unknown[]) => {
      const onEvent = vi.fn(); const close = vi.fn();
      const { matrix } = await setup({ open: async (_name: string, _input: unknown, handlers: Handlers) => {
        for (const event of events) handlers.onEvent(event);
        return { send: vi.fn(), close };
      } });
      const outcome = await matrix.terminal.tab.attach(attach, { onEvent }).then(() => "opened", (error: { code: string }) => error.code);
      await caughtUp();
      expect([onEvent.mock.calls.length, close.mock.calls.length]).toEqual(outcome === "opened" ? [events.length, 0] : [0, 1]);
      return outcome;
    };
    expect(await opening([large, snapshot("small"), output(half)])).toBe("opened");
    expect(await opening([output(half), output(half)])).toBe("unavailable");
    expect(await opening([large, large])).toBe("unavailable");
    expect(await opening([snapshot("x".repeat(APP_OS_SNAPSHOT_MAX_CHUNKS * MAX_APP_OS_SNAPSHOT_CHUNK_BYTES))])).toBe("unavailable");
  });

  it("describes operations of a newer gateway, but never the host's own", async () => {
    const { matrix } = await setup({ describe: async () => ({ version: 1, installation: "a".repeat(64), name: "My App", operations: [
      { name: "notes.list", state: "available" }, { name: "kernel.submit", state: "available" }, { name: "os.describe", state: "available" },
      { name: "terminal.tabs.list", state: "needs_approval" }, { name: "Bad Name", state: "available" }, { name: "notes.add", state: "odd" },
    ] }) as never });
    const description = plain(await matrix.os.describe()) as { operations: { name: string; state: string }[] };
    const states = Object.fromEntries(description.operations.filter(({ name }) => !(isPublicApiOperationName(name) && !ENG_635_OPERATIONS.includes(name)) && !Object.hasOwn(DOMAIN_OPERATIONS, name)).map(({ name, state }) => [name, state]));
    expect(states).toEqual({
      "notes.list": "available", "notes.add": "unavailable", "terminal.tabs.list": "needs_approval",
      "terminal.events": "unavailable", "terminal.tab.attach": "unavailable", "permissions.request": "unavailable",
    });
    expect(Object.keys(description)).toEqual(["version", "operations"]);
  });

  it("has one rule for a stream that ends as it opens, whatever the timing or realm", async () => {
    const { runInNewContext } = await import("node:vm");
    const ForeignPromise = runInNewContext("Promise") as PromiseConstructor;
    for (const PromiseKind of [Promise, ForeignPromise]) for (const turns of [0, 1, 2, 3, 4]) {
      const onClose = vi.fn();
      const { matrix } = await setup({ open: (_name: string, _input: unknown, handlers: Handlers) => {
        const opened = PromiseKind.resolve({ send: vi.fn(), close: vi.fn() });
        let later: Promise<unknown> = opened;
        for (let turn = 0; turn < turns; turn++) later = later.then(() => undefined);
        void later.then(() => { handlers.onClose("conflict"); });
        return opened;
      } });
      expect(await failure(() => matrix.terminal.tab.attach(attach, { onClose })), `${turns}`).toEqual(fails("conflict"));
      expect(onClose).not.toHaveBeenCalled();
    }
  });

  it("holds opening events until the app has its stream, then delivers them in order", async () => {
    const order: unknown[] = [];
    let handlers!: Handlers;
    const { matrix } = await setup({ open: async (_name: string, _input: unknown, given: Handlers) => {
      handlers = given;
      given.onEvent({ type: "output", seq: 1, data: "a" });
      return { send: vi.fn(), close: vi.fn() };
    } });
    await matrix.terminal.tab.attach(attach, {
      onEvent: (frame) => { order.push(frame.type === "output" ? frame.seq : frame.type); }, onClose: (reason) => { order.push(reason); },
    }).then(() => { order.push("handed"); });
    handlers.onEvent({ type: "output", seq: 2, data: "b" });
    handlers.onClose("ended");
    handlers.onEvent({ type: "output", seq: 3, data: "late" });
    await vi.waitFor(() => { expect(order).toEqual(["handed", 1, 2, "ended"]); });
  });

  it("drops opening events of a failed subscription and refuses too many", async () => {
    const onEvent = vi.fn(); const onClose = vi.fn(); const close = vi.fn();
    const failed = await setup({ open: async (_name: string, _input: unknown, handlers: Handlers) => {
      handlers.onEvent({ type: "output", seq: 1, data: "a" });
      throw Object.assign(new Error("x"), { code: "denied" });
    } });
    expect(await failure(() => failed.matrix.terminal.tab.attach(attach, { onEvent, onClose }))).toEqual(fails("denied"));
    const flooded = await setup({ open: async (_name: string, _input: unknown, handlers: Handlers) => {
      for (let seq = 0; seq <= APP_OS_OPENING_EVENTS; seq++) handlers.onEvent({ type: "output", seq, data: "a" });
      return { send: vi.fn(), close };
    } });
    expect(await failure(() => flooded.matrix.terminal.tab.attach(attach, { onEvent, onClose }))).toEqual(fails("unavailable"));
    expect(close).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onEvent).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts discovery in the turn the app asked", async () => {
    const order: string[] = [];
    const { matrix } = await setup({
      describe: async () => { order.push("describe"); return { version: 1, operations: [] }; },
      call: async () => { order.push("call"); return { ok: true, result: { granted: true } }; },
    });
    const described = matrix.os.describe();
    await matrix.os.call("permissions.request", { scope: "apps.write" });
    await described;
    expect(order).toEqual(["describe", "call"]);
  });

  it("logs no host text, not even an error's name", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const secret = Object.assign(new Error("x"), { name: "pg_10_0_0_1_Error" });
    const { matrix, state } = await setup({ describe: async () => { throw secret; } });
    state.close.mockImplementation(() => { throw secret; });
    await matrix.os.describe();
    (await matrix.terminal.tab.attach(attach, {})).close();
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("pg_");
    warn.mockRestore();
  });

  it("gives the app its stream before any close of it", async () => {
    const order: string[] = [];
    const { matrix, state } = await setup();
    const opening = matrix.terminal.tab.attach(attach, { onClose: () => { order.push("closed"); } });
    const handed = opening.then(() => { order.push("handed"); });
    void opening.then(() => { state.handlers!.onClose("ended"); });
    await handed;
    await vi.waitFor(() => { expect(order).toEqual(["handed", "closed"]); });
  });

  it("forwards null and leaves out only undefined", async () => {
    const { matrix, transport } = await setup();
    await matrix.os.dynamic.subscribe("notes.changes", null, {});
    await matrix.os.dynamic.subscribe("notes.changes", undefined, {});
    expect(plain(vi.mocked(transport.open).mock.calls.map((call) => call[1]))).toEqual([null, {}]);
  });

  it("reads no more of a description than its limit", async () => {
    let read = 0;
    const operations = new Proxy(Array.from({ length: 20_000 }, (_, index) => ({ name: `notes.op${index}`, state: "available" })), {
      get(target, key, receiver) { if (typeof key === "string" && /^\d+$/.test(key)) read++; return Reflect.get(target, key, receiver) as unknown; },
    });
    const { matrix } = await setup({ describe: async () => ({ version: 1, operations }) as never });
    expect((await matrix.os.describe()).operations).toHaveLength(256);
    expect(read).toBeLessThanOrEqual(256);
  });

  it("calls operations it was not built with through the dynamic path", async () => {
    const { matrix, transport } = await setup({ call: vi.fn(async () => ({ ok: true as const, result: ["a"] })) });
    expect(plain(await matrix.os.dynamic.call("notes.list", { limit: 1 }))).toEqual(["a"]);
    await matrix.os.dynamic.subscribe("notes.changes", {}, {});
    expect(plain(vi.mocked(transport.call).mock.calls)).toEqual([["notes.list", { limit: 1 }]]);
    expect(vi.mocked(transport.open).mock.calls[0]![0]).toBe("notes.changes");
    for (const name of ["kernel.submit", "os.describe"]) {
      expect(await failure(() => matrix.os.dynamic.call(name, {}))).toEqual(fails("invalid_request"));
    }
  });

  it("keeps every operation the gateway names at the description limit", async () => {
    const operations = Array.from({ length: 256 }, (_, index) => ({ name: `notes.op${index}`, state: "available" }));
    const { matrix } = await setup({ describe: async () => ({ version: 1, operations }) as never });
    expect(plain((await matrix.os.describe()).operations)).toEqual(operations);
  });

  it("turns a refused stream into a coded error", async () => {
    const { matrix } = await setup({ open: async () => { throw Object.assign(new Error("x"), { code: "denied", scope: "terminal.control" }); } });
    expect(await failure(() => matrix.terminal.tab.attach(attach, {}))).toEqual({ ...fails("denied"), scope: "terminal.control" });
  });
});

describe("MATRIX_APP_OS_SOURCE", () => {
  it("can be placed in an inline script and needs no encoder", () => {
    expect(MATRIX_APP_OS_SOURCE).not.toMatch(/<\/script|<!--|TextEncoder|TextDecoder|localStorage|fetch\(/i);
  });

  it("gives every error code its own message, so the code survives a message-only boundary", () => {
    expect(new Set(Object.values(APP_OS_ERROR_MESSAGES)).size).toBe(Object.keys(APP_OS_ERROR_MESSAGES).length);
  });
});
