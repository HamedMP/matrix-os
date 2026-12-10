import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_TAIL_FROM_SEQ,
  ShellSocket,
  type ShellSocketOptions,
  type ShellSocketState,
  type WebSocketLike,
} from "@desktop/renderer/src/lib/shell-socket";

const WORKSPACE_ID = `tws_${"a".repeat(32)}`;
const TAB_ID = `tt_${"b".repeat(32)}`;
const TERMINAL_REF_KEY = `${WORKSPACE_ID}:${TAB_ID}`;
const TERMINAL_REF = { workspaceId: WORKSPACE_ID, tabId: TAB_ID };

function currentServerFrame(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const frame = value as Record<string, unknown>;
  if (typeof frame.type !== "string") return frame;
  if (frame.type === "error" || frame.type === "safe-error") return frame;
  const common = { ...frame, terminalRef: TERMINAL_REF, revision: frame.revision ?? 1 };
  if (frame.type === "attached") {
    return {
      type: "attached",
      terminalRef: TERMINAL_REF,
      canonicalSize: frame.canonicalSize ?? { cols: 120, rows: 40 },
      revision: frame.revision ?? 1,
      nextSeq: frame.nextSeq ?? frame.fromSeq ?? 0,
      ...(frame.capabilities === undefined ? {} : { capabilities: frame.capabilities }),
      ...(frame.ownership === undefined ? {} : { ownership: frame.ownership }),
      ...(frame.leaseEpoch === undefined ? {} : { leaseEpoch: frame.leaseEpoch }),
    };
  }
  if (frame.type === "lease-revoked") return {
    type: "lease-revoked",
    terminalRef: TERMINAL_REF,
    epoch: frame.epoch ?? null,
  };
  if (frame.type === "exit") return {
    type: "exit",
    terminalRef: TERMINAL_REF,
    revision: frame.revision ?? 1,
    exitCode: frame.exitCode ?? frame.code ?? null,
  };
  return common;
}

class FakeWebSocket implements WebSocketLike {
  readonly sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    if (this.closed) throw new Error("send after close");
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.();
  }

  frame(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(currentServerFrame(value)) });
  }

  raw(data: unknown): void {
    this.onmessage?.({ data });
  }

  serverClose(): void {
    this.onclose?.();
  }

  sentFrames(): Array<Record<string, unknown>> {
    return this.sent.map((entry) => JSON.parse(entry) as Record<string, unknown>);
  }

  inputFrames(): string[] {
    return this.sentFrames()
      .filter((frame) => frame.type === "input")
      .map((frame) => String(frame.data));
  }

  resizeFrames(): Array<{ cols: number; rows: number }> {
    return this.sentFrames()
      .filter((frame) => frame.type === "resize")
      .map((frame) => {
        const size = frame.size as Record<string, unknown>;
        return { cols: Number(size.cols), rows: Number(size.rows) };
      });
  }
}

class FakeTimers {
  private now = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();

  readonly set = ((fn: () => void, ms?: number) => {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { at: this.now + (ms ?? 0), fn });
    return id;
  }) as unknown as typeof setTimeout;

  readonly clear = ((handle?: unknown) => {
    if (typeof handle === "number") this.timers.delete(handle);
  }) as unknown as typeof clearTimeout;

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let dueId: number | null = null;
      let dueAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && timer.at < dueAt) {
          dueAt = timer.at;
          dueId = id;
        }
      }
      if (dueId === null) break;
      const due = this.timers.get(dueId);
      this.timers.delete(dueId);
      this.now = Math.max(this.now, dueAt);
      due?.fn();
    }
    this.now = target;
  }

  get pendingCount(): number {
    return this.timers.size;
  }
}

interface RecordedEvents {
  states: Array<{ state: ShellSocketState; detail?: { code?: string } }>;
  outputs: Array<{ data: string; seq: number }>;
  canonicalSizes: Array<{ cols: number; rows: number }>;
  gaps: number;
  exits: number[];
  ownership: Array<"writer" | "observer">;
}

interface Harness {
  socket: ShellSocket;
  sockets: FakeWebSocket[];
  timers: FakeTimers;
  events: RecordedEvents;
  latest(): FakeWebSocket;
  stateNames(): ShellSocketState[];
}

function createHarness(overrides: Partial<ShellSocketOptions> = {}): Harness {
  const sockets: FakeWebSocket[] = [];
  const timers = new FakeTimers();
  const events: RecordedEvents = { states: [], outputs: [], canonicalSizes: [], gaps: 0, exits: [], ownership: [] };
  const socket = new ShellSocket({
    baseUrl: "https://app.matrix-os.com",
    sessionName: TERMINAL_REF_KEY,
    runtimeSlot: "primary",
    events: {
      onState: (state, detail) => {
        events.states.push(detail === undefined ? { state } : { state, detail });
      },
      onOutput: (data, seq) => {
        events.outputs.push({ data, seq });
      },
      onCanonicalSize: (size) => {
        events.canonicalSizes.push(size);
      },
      onOwnershipChange: (role) => {
        events.ownership.push(role);
      },
      onGap: () => {
        events.gaps += 1;
      },
      onExit: (code) => {
        events.exits.push(code);
      },
    },
    createWebSocket: (url) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws;
    },
    setTimeoutFn: timers.set,
    clearTimeoutFn: timers.clear,
    random: () => 0,
    ...overrides,
  });
  return {
    socket,
    sockets,
    timers,
    events,
    latest: () => {
      const ws = sockets[sockets.length - 1];
      if (!ws) throw new Error("no socket created yet");
      return ws;
    },
    stateNames: () => events.states.map((entry) => entry.state),
  };
}

function connectAndAttach(h: Harness): void {
  h.socket.connect();
  h.latest().open();
  h.latest().frame({ type: "attached", nextSeq: 0, capabilities: ["binary-input-v1"] });
}

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  warnSpy.mockRestore();
});

describe("ShellSocket URL building", () => {
  it("first connect attaches with the live-tail sentinel over wss", () => {
    const h = createHarness();
    h.socket.connect();
    expect(h.latest().url).toBe(
      `wss://app.matrix-os.com/ws/terminal/tab?workspaceId=${WORKSPACE_ID}&tabId=${TAB_ID}&client=electron&fromSeq=${LIVE_TAIL_FROM_SEQ}&lease=exclusive&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1&creditCapability=credit-v1`,
    );
    expect(LIVE_TAIL_FROM_SEQ).toBe(9_007_199_254_740_991);
  });

  it("includes encoded Chat authorization on initial, reconnect, and detach attach URLs", () => {
    const h = createHarness({ chatId: "chat_selected-one" });
    connectAndAttach(h);
    expect(h.sockets[0]?.url).toContain("&chat=chat_selected-one");

    h.latest().frame({ type: "output", seq: 41, data: "x" });
    h.latest().serverClose();
    h.timers.advance(500);
    expect(h.latest().url).toContain(`workspaceId=${WORKSPACE_ID}&tabId=${TAB_ID}&client=electron&fromSeq=42&chat=chat_selected-one`);

    h.socket.detach();
    expect(h.sockets).toHaveLength(3);
    expect(h.latest().url).toContain("&chat=chat_selected-one");
  });

  it("attaches a Herdr terminal through the Herdr socket with the same query", () => {
    const herdrWorkspace = "tws_00000000000000000000006865726472";
    const h = createHarness({ sessionName: `${herdrWorkspace}:${TAB_ID}` });
    h.socket.connect();
    expect(h.latest().url).toBe(
      `wss://app.matrix-os.com/ws/terminal/herdr?workspaceId=${herdrWorkspace}&tabId=${TAB_ID}&client=electron&fromSeq=${LIVE_TAIL_FROM_SEQ}&lease=exclusive&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1&creditCapability=credit-v1`,
    );
  });

  it("keeps standalone workspace-tab URLs free of Chat context", () => {
    const h = createHarness();
    h.socket.connect();
    expect(h.latest().url).toBe(
      `wss://app.matrix-os.com/ws/terminal/tab?workspaceId=${WORKSPACE_ID}&tabId=${TAB_ID}&client=electron&fromSeq=${LIVE_TAIL_FROM_SEQ}&lease=exclusive&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1&creditCapability=credit-v1`,
    );
    expect(h.latest().url).not.toContain("chat=");
  });

  it("declares a hard client size and applies authority-confirmed grid changes", () => {
    const h = createHarness({ clientClass: "hard" });
    h.socket.resize(132, 36);
    h.socket.connect();

    expect(h.latest().url).toContain("client=electron");
    expect(h.latest().url).toContain("cols=132&rows=36");
    h.latest().open();
    h.latest().frame({
      type: "attached",
      session: "main",
      state: "running",
      fromSeq: 0,
      canonicalSize: { cols: 132, rows: 36 },
    });
    h.latest().frame({ type: "canonical-size", canonicalSize: { cols: 120, rows: 30 } });

    expect(h.events.canonicalSizes).toEqual([{ cols: 132, rows: 36 }, { cols: 120, rows: 30 }]);
  });

  it("keeps an idle attachment healthy with periodic heartbeat pings", () => {
    const h = createHarness();
    h.socket.resize(120, 40);
    h.socket.connect();
    h.latest().open();
    h.latest().frame({
      type: "attached",
      session: "main",
      state: "running",
      fromSeq: 0,
    });

    h.timers.advance(30_000);
    expect(h.latest().sentFrames()).toContainEqual({ type: "ping", terminalRef: TERMINAL_REF });

    h.latest().frame({ type: "pong" });
    h.timers.advance(30_000);
    expect(h.latest().sentFrames().filter((frame) => frame.type === "ping")).toHaveLength(2);

    h.socket.dispose();
    const pingCount = h.latest().sentFrames().filter((frame) => frame.type === "ping").length;
    h.timers.advance(30_000);
    expect(h.latest().sentFrames().filter((frame) => frame.type === "ping")).toHaveLength(pingCount);
  });

  it("replaces replay state from a durable snapshot", () => {
    const h = createHarness();
    h.socket.resize(120, 40);
    connectAndAttach(h);

    h.latest().frame({
      type: "snapshot",
      seq: 7,
      ansi: "\u001b[?1000hless redraw",
      canonicalSize: { cols: 120, rows: 40 },
      viewport: { top: 0, rows: 40 },
    });

    expect(h.events.gaps).toBe(0);
    expect(h.events.outputs).toEqual([{ data: "\x1bc\u001b[?1000hless redraw", seq: 7 }]);
  });

  it("converts http base urls to ws and strips trailing slashes", () => {
    const h = createHarness({ baseUrl: "http://localhost:3001/" });
    h.socket.connect();
    expect(h.latest().url).toBe(
      `ws://localhost:3001/ws/terminal/tab?workspaceId=${WORKSPACE_ID}&tabId=${TAB_ID}&client=electron&fromSeq=${LIVE_TAIL_FROM_SEQ}&lease=exclusive&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1&creditCapability=credit-v1`,
    );
  });

  it("appends runtime only for non-primary slots", () => {
    const nonPrimary = createHarness({ runtimeSlot: "vm-2" });
    nonPrimary.socket.connect();
    expect(nonPrimary.latest().url).toContain("&runtime=vm-2");

    const primary = createHarness();
    primary.socket.connect();
    expect(primary.latest().url).not.toContain("runtime=");
  });

  it("requires a workspace/tab ref and rejects websocket auto-create", () => {
    const events = {
      onState: () => undefined,
      onOutput: () => undefined,
      onGap: () => undefined,
      onExit: () => undefined,
    };
    expect(
      () => new ShellSocket({ baseUrl: "https://x", runtimeSlot: "primary", events }),
    ).toThrow(/workspace\/tab reference/);
    expect(
      () =>
        new ShellSocket({
          baseUrl: "https://x",
          sessionName: TERMINAL_REF_KEY,
          cwd: "/b",
          runtimeSlot: "primary",
          events,
        }),
    ).toThrow(/workspace\/tab reference/);
  });

  it("reconnects from lastSeq+1", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "output", seq: 41, data: "x" });
    h.latest().serverClose();
    h.timers.advance(500);
    expect(h.sockets).toHaveLength(2);
    expect(h.latest().url).toBe(
      `wss://app.matrix-os.com/ws/terminal/tab?workspaceId=${WORKSPACE_ID}&tabId=${TAB_ID}&client=electron&fromSeq=42&lease=exclusive&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1&creditCapability=credit-v1`,
    );
  });

  it("reconnects with the live-tail sentinel when no output has arrived yet", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().serverClose();
    h.timers.advance(500);
    expect(h.sockets).toHaveLength(2);
    expect(h.latest().url).toBe(
      `wss://app.matrix-os.com/ws/terminal/tab?workspaceId=${WORKSPACE_ID}&tabId=${TAB_ID}&client=electron&fromSeq=${LIVE_TAIL_FROM_SEQ}&lease=exclusive&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1&creditCapability=credit-v1`,
    );
  });

  it("accepts a reconnect handshake after a higher workspace resize revision", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 2, nextSeq: 0 });
    h.latest().frame({
      type: "canonical-size",
      revision: 9,
      canonicalSize: { cols: 132, rows: 36 },
    });

    h.latest().serverClose();
    h.timers.advance(500);
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 2, nextSeq: 0 });

    expect(h.socket.state).toBe("attached");
    expect(h.stateNames()).toEqual(["connecting", "attached", "reconnecting", "attached"]);
  });
});

describe("ShellSocket server frames", () => {
  it("starts in connecting state and reaches attached", () => {
    const h = createHarness();
    expect(h.socket.state).toBe("connecting");
    connectAndAttach(h);
    expect(h.socket.state).toBe("attached");
    expect(h.stateNames()).toEqual(["connecting", "attached"]);
  });

  it("becomes a read-only observer on lease revocation without reconnecting", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();
    h.latest().frame({ type: "attached", nextSeq: 0, ownership: "writer", leaseEpoch: 1 });
    h.socket.sendInput("before");

    h.latest().frame({ type: "lease-revoked", epoch: 1 });
    h.socket.sendInput("after");
    h.latest().frame({ type: "output", seq: 1, data: "still following" });
    h.timers.advance(60_000);

    expect(h.events.ownership).toEqual(["writer", "observer"]);
    expect(h.latest().inputFrames()).toEqual(["before"]);
    expect(h.events.outputs).toEqual([{ data: "still following", seq: 1 }]);
    expect(h.socket.state).toBe("attached");
    expect(h.sockets).toHaveLength(1);
  });

  it("reconnects a displaced device as an observer until Continue here is chosen", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "lease-revoked", epoch: 1 });

    h.latest().serverClose();
    h.timers.advance(500);

    expect(h.sockets).toHaveLength(2);
    expect(new URL(h.latest().url).searchParams.get("lease")).toBe("observe");
  });

  it("tracks lastSeq and emits output", () => {
    const h = createHarness();
    connectAndAttach(h);
    expect(h.socket.lastSeq).toBe(0);
    h.latest().frame({ type: "output", seq: 7, data: "hello" });
    h.latest().frame({ type: "output", seq: 8, data: "world" });
    expect(h.events.outputs).toEqual([
      { data: "hello", seq: 7 },
      { data: "world", seq: 8 },
    ]);
    expect(h.socket.lastSeq).toBe(8);
  });

  it("keeps output flowing after a higher workspace resize revision", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 2, nextSeq: 0 });
    h.latest().frame({
      type: "canonical-size",
      revision: 9,
      canonicalSize: { cols: 132, rows: 36 },
    });
    h.latest().frame({ type: "output", revision: 3, seq: 1, data: "still live" });

    expect(h.events.outputs).toEqual([{ data: "still live", seq: 1 }]);
  });

  it("keeps output flowing when resize reports a lower workspace revision than the tab", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 9, nextSeq: 0 });
    h.latest().frame({
      type: "canonical-size",
      revision: 3,
      canonicalSize: { cols: 132, rows: 36 },
    });
    h.latest().frame({ type: "output", revision: 3, seq: 1, data: "still live" });
    h.latest().frame({ type: "exit", revision: 4, code: 0 });

    expect(h.events.outputs).toEqual([{ data: "still live", seq: 1 }]);
    expect(h.events.exits).toEqual([0]);
    expect(h.socket.state).toBe("ended");
  });

  it("keeps newer retained output when reconnect sends an older snapshot", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "output", seq: 7, data: "newer live output" });

    h.latest().serverClose();
    h.timers.advance(500);
    h.latest().open();
    h.latest().frame({ type: "attached", nextSeq: 8 });
    h.latest().frame({
      type: "snapshot",
      seq: 5,
      ansi: "older checkpoint",
      canonicalSize: { cols: 120, rows: 40 },
      viewport: { top: 0, rows: 40 },
    });

    expect(h.events.gaps).toBe(0);
    expect(h.events.outputs).toEqual([{ data: "newer live output", seq: 7 }]);
    expect(h.socket.lastSeq).toBe(7);
  });

  it("keeps newer retained output when a routine checkpoint advances terminal revision", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "output", revision: 4, seq: 7, data: "newer live output" });

    h.latest().serverClose();
    h.timers.advance(500);
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 5, nextSeq: 6 });
    h.latest().frame({
      type: "snapshot",
      revision: 5,
      presentationRevision: 0,
      seq: 5,
      ansi: "routine checkpoint",
      canonicalSize: { cols: 120, rows: 40 },
      viewport: { top: 0, rows: 40 },
    });

    expect(h.events.gaps).toBe(0);
    expect(h.events.outputs).toEqual([{ data: "newer live output", seq: 7 }]);
    expect(h.socket.lastSeq).toBe(7);
  });

  it("accepts an ordinary snapshot after synthetic live-tail output", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({
      type: "output",
      revision: 1,
      seq: LIVE_TAIL_FROM_SEQ,
      data: "pre-reset live output",
    });

    h.latest().serverClose();
    h.timers.advance(500);
    expect(h.latest().url).toContain(`fromSeq=${LIVE_TAIL_FROM_SEQ}`);
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 2, nextSeq: 4 });
    h.latest().frame({
      type: "snapshot",
      revision: 2,
      presentationRevision: 0,
      seq: 3,
      ansi: "replacement presentation",
      canonicalSize: { cols: 120, rows: 40 },
      viewport: { top: 0, rows: 40 },
    });

    expect(h.events.gaps).toBe(0);
    expect(h.events.outputs).toEqual([
      { data: "pre-reset live output", seq: LIVE_TAIL_FROM_SEQ },
      { data: "\x1bcreplacement presentation", seq: 3 },
    ]);
    expect(h.socket.lastSeq).toBe(3);
  });

  it("does not append a repeated live-tail sequence after reconnect", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({
      type: "output",
      revision: 1,
      seq: LIVE_TAIL_FROM_SEQ,
      data: "live tail once",
    });

    h.latest().serverClose();
    h.timers.advance(500);
    expect(h.latest().url).toContain(`fromSeq=${LIVE_TAIL_FROM_SEQ}`);
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 2, nextSeq: LIVE_TAIL_FROM_SEQ });
    h.latest().frame({
      type: "output",
      revision: 2,
      seq: LIVE_TAIL_FROM_SEQ,
      data: "live tail once",
    });

    expect(h.events.outputs).toEqual([
      { data: "live tail once", seq: LIVE_TAIL_FROM_SEQ },
    ]);
  });

  it("preserves the resume watermark after an authoritative replacement snapshot", () => {
    const h = createHarness();
    connectAndAttach(h);
    for (let seq = 4; seq <= 7; seq += 1) {
      h.latest().frame({ type: "output", revision: 1, seq, data: `retained ${seq}` });
    }

    h.latest().serverClose();
    h.timers.advance(500);
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 2, nextSeq: 8 });
    h.latest().frame({
      type: "snapshot",
      revision: 2,
      presentationRevision: 1,
      seq: 3,
      ansi: "replacement presentation",
      canonicalSize: { cols: 120, rows: 40 },
      viewport: { top: 0, rows: 40 },
    });

    expect(h.sockets[1]?.closed).toBe(false);
    expect(h.socket.lastSeq).toBe(7);
    expect(h.events.outputs).toEqual([
      { data: "retained 4", seq: 4 },
      { data: "retained 5", seq: 5 },
      { data: "retained 6", seq: 6 },
      { data: "retained 7", seq: 7 },
      { data: "\x1bcreplacement presentation", seq: 3 },
    ]);
    h.latest().frame({ type: "output", revision: 3, seq: 8, data: "replacement 8" });
    expect(h.events.outputs.at(-1)).toEqual({ data: "replacement 8", seq: 8 });
    expect(h.sockets).toHaveLength(2);
  });

  it("resets to a replacement presentation when retained replay is incomplete", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "output", revision: 1, seq: 7, data: "complete live presentation" });

    h.latest().serverClose();
    h.timers.advance(500);
    h.latest().open();
    h.latest().frame({ type: "attached", revision: 2, nextSeq: 8 });
    h.latest().frame({
      type: "snapshot",
      revision: 2,
      presentationRevision: 1,
      seq: 3,
      ansi: "replacement outside retention",
      canonicalSize: { cols: 120, rows: 40 },
      viewport: { top: 0, rows: 40 },
    });

    expect(h.sockets[1]?.closed).toBe(false);
    expect(h.events.gaps).toBe(0);
    expect(h.events.outputs).toEqual([
      { data: "complete live presentation", seq: 7 },
      { data: "\x1bcreplacement outside retention", seq: 3 },
    ]);
    expect(h.socket.lastSeq).toBe(7);
    expect(h.socket.state).toBe("attached");

    h.latest().frame({ type: "output", revision: 3, seq: 8, data: "new-presentation output" });
    expect(h.events.outputs.at(-1)).toEqual({ data: "new-presentation output", seq: 8 });
    expect(h.socket.lastSeq).toBe(8);
    expect(h.sockets).toHaveLength(2);
  });

  it("ends on exit with the exit code and never reconnects", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "exit", code: 3 });
    expect(h.events.exits).toEqual([3]);
    expect(h.socket.state).toBe("ended");
    h.timers.advance(120_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("closes the socket before notifying onExit", () => {
    let h!: Harness;
    let closedDuringExit = false;
    h = createHarness({
      events: {
        onState: (state, detail) => {
          h.events.states.push(detail === undefined ? { state } : { state, detail });
        },
        onOutput: (data, seq) => h.events.outputs.push({ data, seq }),
        onGap: () => {
          h.events.gaps += 1;
        },
        onExit: (code) => {
          closedDuringExit = h.latest().closed;
          h.events.exits.push(code);
        },
      },
    });
    connectAndAttach(h);
    h.latest().frame({ type: "exit", code: 0 });
    expect(closedDuringExit).toBe(true);
  });

  it("notifies onExit before the ended state callback", () => {
    const order: string[] = [];
    const h = createHarness({
      events: {
        onState: (state) => {
          order.push(`state:${state}`);
        },
        onOutput: () => undefined,
        onGap: () => undefined,
        onExit: (code) => {
          order.push(`exit:${code}`);
        },
      },
    });
    connectAndAttach(h);

    h.latest().frame({ type: "exit", code: 7 });

    expect(order).toEqual(["state:connecting", "state:attached", "exit:7", "state:ended"]);
  });

  it("ignores pong frames", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "pong" });
    expect(h.stateNames()).toEqual(["connecting", "attached"]);
    expect(h.events.outputs).toHaveLength(0);
  });

  it("emits onGap for replay-evicted", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "replay-evicted", fromSeq: 1, nextSeq: 60 });
    expect(h.events.gaps).toBe(1);
  });

  it("ignores pre-attach replay frames so reconnect remains a live tail", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();
    h.latest().frame({ type: "output", seq: 41, data: "early" });
    h.latest().frame({ type: "replay-evicted", fromSeq: 1, nextSeq: 42 });
    expect(h.events.outputs).toEqual([]);
    expect(h.events.gaps).toBe(0);
    expect(h.socket.lastSeq).toBe(0);

    h.latest().serverClose();
    h.timers.advance(500);
    expect(h.sockets).toHaveLength(2);
    expect(h.latest().url).toBe(
      `wss://app.matrix-os.com/ws/terminal/tab?workspaceId=${WORKSPACE_ID}&tabId=${TAB_ID}&client=electron&fromSeq=${LIVE_TAIL_FROM_SEQ}&lease=exclusive&inputCapability=binary-input-v1&scrollCapability=native-scroll-v1&creditCapability=credit-v1`,
    );
  });

  it("treats session_not_found, invalid_request, and attach_failed as fatal and never reconnects", () => {
    for (const code of ["session_not_found", "invalid_request", "attach_failed"]) {
      const h = createHarness();
      h.socket.connect();
      h.latest().open();
      h.latest().frame({ type: "error", code, message: "nope" });
      expect(h.socket.state).toBe("fatal");
      expect(h.events.states.at(-1)).toEqual({ state: "fatal", detail: { code } });
      h.latest().serverClose();
      h.timers.advance(120_000);
      expect(h.sockets).toHaveLength(1);
    }
  });

  it("logs and continues on non-fatal error codes", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "error", code: "buffer_overflow", message: "slow down" });
    expect(h.socket.state).toBe("attached");
    expect(warnSpy).toHaveBeenCalled();
    h.latest().frame({ type: "output", seq: 1, data: "still alive" });
    expect(h.events.outputs).toEqual([{ data: "still alive", seq: 1 }]);
  });

  it("keeps the handshake timeout active after a pre-attach non-fatal error", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();
    h.latest().frame({ type: "error", code: "buffer_overflow", message: "slow down" });

    h.timers.advance(9_999);
    expect(h.sockets).toHaveLength(1);
    h.timers.advance(1);

    expect(h.socket.state).toBe("reconnecting");
    h.timers.advance(500);
    expect(h.sockets).toHaveLength(2);
  });

  it("ignores malformed JSON frames without crashing", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().raw("{not json");
    expect(warnSpy).toHaveBeenCalled();
    h.latest().frame({ type: "output", seq: 2, data: "ok" });
    expect(h.events.outputs).toEqual([{ data: "ok", seq: 2 }]);
  });

  it("ignores non-string and non-object frames", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().raw(42);
    h.latest().raw(new ArrayBuffer(4));
    h.latest().frame("just-a-string");
    h.latest().frame(null);
    expect(h.events.outputs).toHaveLength(0);
    expect(h.socket.state).toBe("attached");
  });

  it("ignores unknown frame types and invalid field shapes", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "mystery" });
    h.latest().frame({ type: "output", seq: "nan", data: "x" });
    h.latest().frame({ type: "output", seq: 1 });
    h.latest().frame({ type: "exit", code: "one" });
    expect(h.events.outputs).toHaveLength(0);
    expect(h.events.exits).toHaveLength(0);
    expect(h.socket.state).toBe("attached");
  });
});

describe("ShellSocket reconnect", () => {
  it("reconnects after an unexpected close with the base 500ms delay", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().serverClose();
    expect(h.socket.state).toBe("reconnecting");
    h.timers.advance(499);
    expect(h.sockets).toHaveLength(1);
    h.timers.advance(1);
    expect(h.sockets).toHaveLength(2);
  });

  it("reconnects when the websocket opens but never sends an attach frame", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();

    h.timers.advance(9_999);
    expect(h.sockets).toHaveLength(1);
    expect(h.socket.state).toBe("connecting");

    h.timers.advance(1);
    expect(h.socket.state).toBe("reconnecting");
    h.timers.advance(500);
    expect(h.sockets).toHaveLength(2);
  });

  it("doubles the backoff and reports connection-lost after 2 failed attempts while still retrying", () => {
    const h = createHarness();
    connectAndAttach(h);

    h.latest().serverClose();
    h.timers.advance(500);
    expect(h.sockets).toHaveLength(2);

    h.latest().serverClose();
    expect(h.stateNames()).not.toContain("connection-lost");
    h.timers.advance(999);
    expect(h.sockets).toHaveLength(2);
    h.timers.advance(1);
    expect(h.sockets).toHaveLength(3);

    h.latest().serverClose();
    expect(h.socket.state).toBe("connection-lost");
    h.timers.advance(2000);
    expect(h.sockets).toHaveLength(4);
  });

  it("caps the retry interval at 30s and keeps retrying", () => {
    const h = createHarness();
    connectAndAttach(h);
    const delays = [500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000];
    for (const delay of delays) {
      h.latest().serverClose();
      h.timers.advance(delay - 1);
      const before = h.sockets.length;
      h.timers.advance(1);
      expect(h.sockets.length).toBe(before + 1);
    }
  });

  it("applies jitter as delay * (1 - 0.5 * random())", () => {
    const h = createHarness({ random: () => 1 });
    connectAndAttach(h);
    h.latest().serverClose();
    h.timers.advance(249);
    expect(h.sockets).toHaveLength(1);
    h.timers.advance(1);
    expect(h.sockets).toHaveLength(2);
  });

  it("resets the attempt counter on a successful attach", () => {
    const h = createHarness();
    connectAndAttach(h);

    h.latest().serverClose();
    h.timers.advance(500);
    h.latest().serverClose();
    h.timers.advance(1000);
    h.latest().serverClose();
    expect(h.socket.state).toBe("connection-lost");
    h.timers.advance(2000);

    h.latest().open();
    h.latest().frame({
      type: "attached",
      session: "main",
      state: "running",
      fromSeq: 0,
      capabilities: ["binary-input-v1"],
    });
    expect(h.socket.state).toBe("attached");

    h.latest().serverClose();
    expect(h.socket.state).toBe("reconnecting");
    h.timers.advance(499);
    expect(h.sockets).toHaveLength(4);
    h.timers.advance(1);
    expect(h.sockets).toHaveLength(5);
  });

  it("schedules a retry when the websocket factory throws", () => {
    let fail = true;
    const sockets: FakeWebSocket[] = [];
    const h = createHarness({
      createWebSocket: (url) => {
        if (fail) {
          fail = false;
          throw new Error("boom");
        }
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    h.socket.connect();
    expect(h.socket.state).toBe("reconnecting");
    h.timers.advance(500);
    expect(sockets).toHaveLength(1);
  });
});

describe("ShellSocket resize coalescing", () => {
  it("debounces at 220ms during the startup window", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.socket.resize(120, 40);
    h.timers.advance(90);
    expect(h.latest().resizeFrames()).toHaveLength(0);
    h.timers.advance(130);
    expect(h.latest().resizeFrames()).toEqual([{ cols: 120, rows: 40 }]);
  });

  it("debounces at 90ms once the startup window settles (300ms after attach)", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.timers.advance(300);
    h.socket.resize(100, 30);
    h.timers.advance(89);
    expect(h.latest().resizeFrames()).toHaveLength(0);
    h.timers.advance(1);
    expect(h.latest().resizeFrames()).toEqual([{ cols: 100, rows: 30 }]);
  });

  it("coalesces rapid resizes into one send of the latest dims", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.timers.advance(300);
    h.socket.resize(100, 30);
    h.timers.advance(50);
    h.socket.resize(101, 31);
    h.timers.advance(90);
    expect(h.latest().resizeFrames()).toEqual([{ cols: 101, rows: 31 }]);
  });

  it("does not resend unchanged dims", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.timers.advance(300);
    h.socket.resize(80, 24);
    h.timers.advance(90);
    h.socket.resize(80, 24);
    h.timers.advance(90);
    expect(h.latest().resizeFrames()).toEqual([{ cols: 80, rows: 24 }]);
  });

  it("clamps cols to 1..500 and rows to 1..200", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.timers.advance(300);
    h.socket.resize(9999, 9999);
    h.timers.advance(90);
    h.socket.resize(0, -5);
    h.timers.advance(90);
    expect(h.latest().resizeFrames()).toEqual([
      { cols: 500, rows: 200 },
      { cols: 20, rows: 5 },
    ]);
  });

  it("sends last known dims 900ms after attach when none were sent", () => {
    const h = createHarness();
    h.socket.connect();
    h.socket.resize(90, 30);
    h.timers.advance(220);
    h.latest().open();
    h.latest().frame({ type: "attached", session: "main", state: "running", fromSeq: 0 });
    h.timers.advance(899);
    expect(h.latest().resizeFrames()).toHaveLength(0);
    h.timers.advance(1);
    expect(h.latest().resizeFrames()).toEqual([{ cols: 90, rows: 30 }]);
  });

  it("skips the 900ms fallback when a resize was already sent after attach", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.socket.resize(120, 40);
    h.timers.advance(220);
    expect(h.latest().resizeFrames()).toHaveLength(1);
    h.timers.advance(680);
    expect(h.latest().resizeFrames()).toHaveLength(1);
  });

  it("skips the 900ms fallback when the caller never provided dims", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.timers.advance(900);
    expect(h.latest().resizeFrames()).toHaveLength(0);
  });

  it("resends dims to a fresh connection after reconnect via the fallback", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.timers.advance(300);
    h.socket.resize(100, 30);
    h.timers.advance(90);
    expect(h.latest().resizeFrames()).toEqual([{ cols: 100, rows: 30 }]);

    h.latest().serverClose();
    h.timers.advance(500);
    h.latest().open();
    h.latest().frame({ type: "attached", session: "main", state: "running", fromSeq: 0 });
    h.timers.advance(900);
    expect(h.latest().resizeFrames()).toEqual([{ cols: 100, rows: 30 }]);
  });
});

describe("ShellSocket input", () => {
  it("falls back to a compatible text frame when an older runtime does not advertise binary input", () => {
    const h = createHarness();
    h.socket.connect();
    h.latest().open();
    h.latest().frame({ type: "attached", nextSeq: 0 });

    h.socket.sendBinary("\x1b]10;rgb:1111/2222/3333\x07");

    expect(h.latest().sentFrames()).toContainEqual({
      type: "input",
      terminalRef: TERMINAL_REF,
      data: "\x1b]10;rgb:1111/2222/3333\x07",
    });
  });

  it("preserves xterm binary reports in a dedicated base64 frame", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.socket.sendBinary("\x1b]10;?\x07\x1b\\\x1b[<64;15;5M\x80\xff");

    expect(h.latest().sentFrames()).toContainEqual({
      type: "binary",
      terminalRef: TERMINAL_REF,
      dataBase64: "G10xMDs/BxtcG1s8NjQ7MTU7NU2A/w==",
    });
  });

  it("rejects an invalid binary report before sending any partial chunks", () => {
    const h = createHarness();
    connectAndAttach(h);
    const before = h.latest().sent.length;

    h.socket.sendBinary(`${"x".repeat(32_768)}\u{100}`);

    expect(h.latest().sent).toHaveLength(before);
  });

  it("chunks large input into <=32768-char pieces", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.socket.sendInput("a".repeat(70_000));
    const chunks = h.latest().inputFrames();
    expect(chunks.map((chunk) => chunk.length)).toEqual([32_768, 32_768, 4464]);
    expect(chunks.join("")).toBe("a".repeat(70_000));
  });

  it("buffers input typed before attach and flushes it in order on attach", () => {
    const h = createHarness();
    h.socket.connect();
    h.socket.sendInput("hel");
    h.socket.sendInput("lo");
    expect(h.latest().sent).toHaveLength(0);
    h.latest().open();
    h.latest().frame({
      type: "attached",
      session: "main",
      state: "running",
      fromSeq: 0,
      capabilities: ["binary-input-v1"],
    });
    expect(h.latest().inputFrames()).toEqual(["hel", "lo"]);
  });

  it("keeps text and terminal protocol replies ordered while an attachment connects", () => {
    const h = createHarness();
    h.socket.connect();
    h.socket.sendInput("a");
    h.socket.sendBinary("\x1b]10;rgb:1111/2222/3333\x07");
    h.socket.sendInput("b");

    h.latest().open();
    h.latest().frame({
      type: "attached",
      session: "main",
      state: "running",
      fromSeq: 0,
      capabilities: ["binary-input-v1"],
    });

    expect(h.latest().sentFrames().slice(0, 3)).toEqual([
      { type: "input", terminalRef: TERMINAL_REF, data: "a" },
      {
        type: "binary",
        terminalRef: TERMINAL_REF,
        dataBase64: "G10xMDtyZ2I6MTExMS8yMjIyLzMzMzMH",
      },
      { type: "input", terminalRef: TERMINAL_REF, data: "b" },
    ]);
  });

  it("flushes pending input before the attached state callback runs", () => {
    let h!: Harness;
    let framesSeenOnAttach: string[] = [];
    h = createHarness({
      events: {
        onState: (state, detail) => {
          h.events.states.push(detail === undefined ? { state } : { state, detail });
          if (state === "attached") framesSeenOnAttach = h.latest().inputFrames();
        },
        onOutput: (data, seq) => h.events.outputs.push({ data, seq }),
        onGap: () => {
          h.events.gaps += 1;
        },
        onExit: (code) => h.events.exits.push(code),
      },
    });
    h.socket.connect();
    h.socket.sendInput("queued");
    h.latest().open();
    h.latest().frame({ type: "attached", session: "main", state: "running", fromSeq: 0 });
    expect(framesSeenOnAttach).toEqual(["queued"]);
  });

  it("does not split surrogate pairs across input chunks", () => {
    const h = createHarness();
    connectAndAttach(h);
    const input = `${"a".repeat(32_767)}😀b`;
    h.socket.sendInput(input);
    const chunks = h.latest().inputFrames();
    expect(chunks.join("")).toBe(input);
    expect(chunks[0]).toBe("a".repeat(32_767));
    expect(chunks[1]).toBe("😀b");
  });

  it("caps the pre-attach buffer at 64 chunks, dropping the oldest", () => {
    const h = createHarness();
    h.socket.connect();
    for (let i = 0; i < 70; i += 1) {
      h.socket.sendInput(`c${i}`);
    }
    h.latest().open();
    h.latest().frame({ type: "attached", session: "main", state: "running", fromSeq: 0 });
    const flushed = h.latest().inputFrames();
    expect(flushed).toHaveLength(64);
    expect(flushed[0]).toBe("c6");
    expect(flushed.at(-1)).toBe("c69");
  });

  it("ignores input after the session ends", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().frame({ type: "exit", code: 0 });
    const before = h.latest().sent.length;
    h.socket.sendInput("ghost");
    expect(h.latest().sent).toHaveLength(before);
  });
});

describe("ShellSocket detach and dispose", () => {
  it("detach sends a detach frame, closes, ends, and never reconnects", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.socket.detach();
    expect(h.latest().sentFrames()).toContainEqual(expect.objectContaining({ type: "detach", terminalRef: TERMINAL_REF }));
    expect(h.latest().closed).toBe(true);
    expect(h.socket.state).toBe("ended");
    expect(h.timers.pendingCount).toBe(0);
    h.timers.advance(120_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("clears attach timers when attached callback detaches immediately", () => {
    let h!: Harness;
    h = createHarness({
      events: {
        onState: (state, detail) => {
          h.events.states.push(detail === undefined ? { state } : { state, detail });
          if (state === "attached") h.socket.detach();
        },
        onOutput: (data, seq) => h.events.outputs.push({ data, seq }),
        onGap: () => {
          h.events.gaps += 1;
        },
        onExit: (code) => h.events.exits.push(code),
      },
    });

    connectAndAttach(h);

    expect(h.socket.state).toBe("ended");
    expect(h.timers.pendingCount).toBe(0);
  });

  it("detach during a pending reconnect sends a detach frame through a cleanup attach", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().serverClose();
    expect(h.socket.state).toBe("reconnecting");
    h.socket.detach();
    expect(h.socket.state).toBe("ended");
    expect(h.sockets).toHaveLength(2);
    h.latest().open();
    h.latest().frame({ type: "attached", session: "main", state: "running", fromSeq: 0 });
    expect(h.latest().sentFrames()).toContainEqual(expect.objectContaining({ type: "detach", terminalRef: TERMINAL_REF }));
    expect(h.latest().closed).toBe(true);
    h.timers.advance(120_000);
    expect(h.sockets).toHaveLength(2);
  });

  it("detach inside reconnecting callback cancels the pending reconnect timer", () => {
    let h!: Harness;
    h = createHarness({
      events: {
        onState: (state, detail) => {
          h.events.states.push(detail === undefined ? { state } : { state, detail });
          if (state === "reconnecting") h.socket.detach();
        },
        onOutput: (data, seq) => h.events.outputs.push({ data, seq }),
        onGap: () => {
          h.events.gaps += 1;
        },
        onExit: (code) => h.events.exits.push(code),
      },
    });

    connectAndAttach(h);
    h.latest().serverClose();

    expect(h.socket.state).toBe("ended");
    expect(h.sockets).toHaveLength(2);
    h.timers.advance(120_000);
    expect(h.sockets).toHaveLength(2);
  });

  it("ignores non-attach frames while cleanup-attaching after end", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().serverClose();
    h.socket.detach();

    h.latest().open();
    h.latest().frame({ type: "output", seq: 2, data: "late" });

    expect(h.socket.state).toBe("ended");
    expect(h.events.outputs).toEqual([]);
    h.latest().frame({ type: "attached", session: "main", state: "running", fromSeq: 0 });
    expect(h.latest().sentFrames()).toContainEqual(expect.objectContaining({ type: "detach", terminalRef: TERMINAL_REF }));
  });

  it("detach while connecting closes the partial socket and cleanup-attaches", () => {
    const h = createHarness();
    h.socket.connect();
    const connecting = h.latest();

    h.socket.detach();

    expect(connecting.sentFrames()).toEqual([]);
    expect(connecting.closed).toBe(true);
    expect(h.socket.state).toBe("ended");
    expect(h.sockets).toHaveLength(2);
    h.latest().open();
    h.latest().frame({ type: "attached", session: "main", state: "running", fromSeq: 0 });
    expect(h.latest().sentFrames()).toContainEqual(expect.objectContaining({ type: "detach", terminalRef: TERMINAL_REF }));
    expect(h.latest().closed).toBe(true);
  });

  it("dispose clears every timer and emits no further events", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.socket.resize(100, 30);
    expect(h.timers.pendingCount).toBeGreaterThan(0);
    const statesBefore = h.events.states.length;
    h.socket.dispose();
    expect(h.timers.pendingCount).toBe(0);
    h.timers.advance(120_000);
    expect(h.sockets).toHaveLength(1);
    expect(h.events.states).toHaveLength(statesBefore);
    expect(h.latest().closed).toBe(true);
  });

  it("dispose during a pending reconnect clears the retry timer", () => {
    const h = createHarness();
    connectAndAttach(h);
    h.latest().serverClose();
    expect(h.timers.pendingCount).toBeGreaterThan(0);
    h.socket.dispose();
    expect(h.timers.pendingCount).toBe(0);
    h.timers.advance(120_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("connect is a no-op when called twice or after dispose", () => {
    const h = createHarness();
    h.socket.connect();
    h.socket.connect();
    expect(h.sockets).toHaveLength(1);

    const disposed = createHarness();
    disposed.socket.connect();
    disposed.socket.dispose();
    disposed.socket.connect();
    expect(disposed.sockets).toHaveLength(1);
  });
});

// Detects: Electron never acknowledging credit-v1 output (the gateway would stop
// after 256 KiB) or acking before the terminal drew it (spec 2772 P7).
describe("ShellSocket credit-v1", () => {
  it("acks each drawn frame's cumulative end for the offered attachment, and restarts on resync", async () => {
    const written: Array<() => void> = [];
    const h = createHarness({
      events: {
        onState: () => undefined,
        onOutput: (_data, _seq, done) => { if (done) written.push(done); },
        onGap: () => undefined,
        onExit: () => undefined,
      },
    });
    h.socket.connect();
    h.latest().open();
    h.latest().raw(JSON.stringify({
      type: "attached", terminalRef: TERMINAL_REF, revision: 1, canonicalSize: { cols: 120, rows: 40 }, nextSeq: 0,
      capabilities: ["credit-v1"], credit: { attachment: "attach-12345678", window: 262_144, bufferBytes: 1_048_576, repaintAfterBytes: 4_194_304 },
    }));
    h.latest().raw(JSON.stringify({ type: "output", terminalRef: TERMINAL_REF, revision: 1, seq: 0, data: "hi", end: 2 }));
    h.latest().raw(JSON.stringify({ type: "output", terminalRef: TERMINAL_REF, revision: 1, seq: 1, data: "yo", end: 4 }));
    const credits = () => h.latest().sentFrames().filter((frame) => frame.type === "credit");
    expect(credits()).toEqual([]);
    for (const done of written.splice(0)) done();
    await vi.waitFor(() => expect(credits()).toEqual([
      { type: "credit", terminalRef: TERMINAL_REF, attachment: "attach-12345678", generation: 0, consumed: 4 },
    ]));

    h.latest().raw(JSON.stringify({ type: "resync", terminalRef: TERMINAL_REF, revision: 2, generation: 1, reason: "behind" }));
    h.latest().raw(JSON.stringify({ type: "output", terminalRef: TERMINAL_REF, revision: 2, seq: 9, data: "z", end: 1 }));
    for (const done of written.splice(0)) done();
    await vi.waitFor(() => expect(credits().at(-1)).toMatchObject({ generation: 1, consumed: 1 }));
  });

  it("sends no acks to a gateway that did not offer credit", async () => {
    const written: Array<() => void> = [];
    const h = createHarness({ events: { onState: () => undefined, onOutput: (_d, _s, done) => { if (done) written.push(done); }, onGap: () => undefined, onExit: () => undefined } });
    connectAndAttach(h);
    h.latest().frame({ type: "output", seq: 0, data: "hi" });
    expect(written).toEqual([]);
    expect(h.latest().sentFrames().some((frame) => frame.type === "credit")).toBe(false);
  });
});
