import { describe, expect, it } from "vitest";
import type {
  ShellSocketEvents,
  ShellSocketState,
} from "@desktop/renderer/src/lib/shell-socket";
import {
  AttachManager,
  type SocketControl,
} from "@desktop/renderer/src/features/terminal/attach-manager";

class FakeSocketControl implements SocketControl {
  connected = 0;
  detached = 0;
  disposedCount = 0;
  readonly inputs: string[] = [];
  readonly binaryInputs: string[] = [];
  readonly resizes: Array<{ cols: number; rows: number }> = [];
  readonly scrolls: Array<{ type: string }> = [];
  sizeReleases = 0;

  constructor(
    readonly sessionName: string,
    readonly events: ShellSocketEvents,
    readonly chatId?: string,
  ) {}

  connect(): void {
    this.connected += 1;
  }

  sendInput(data: string): void {
    this.inputs.push(data);
  }

  sendBinary(data: string): void {
    this.binaryInputs.push(data);
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows });
  }

  scroll(frame: { type: "scroll-query" } | { type: "scroll-to"; line: number }): void {
    this.scrolls.push(frame);
  }

  releaseSize(): void {
    this.sizeReleases += 1;
  }

  detach(): void {
    this.detached += 1;
  }

  dispose(): void {
    this.disposedCount += 1;
  }
}

interface RecordedEvents {
  states: ShellSocketState[];
  outputs: Array<{ data: string; seq: number }>;
  gaps: number;
  exits: number[];
}

function recordingEvents(): { calls: RecordedEvents; events: ShellSocketEvents } {
  const calls: RecordedEvents = { states: [], outputs: [], gaps: 0, exits: [] };
  const events: ShellSocketEvents = {
    onState: (state) => {
      calls.states.push(state);
    },
    onOutput: (data, seq) => {
      calls.outputs.push({ data, seq });
    },
    onGap: () => {
      calls.gaps += 1;
    },
    onExit: (code) => {
      calls.exits.push(code);
    },
  };
  return { calls, events };
}

function createManager(bufferCacheCap?: number): {
  manager: AttachManager;
  created: FakeSocketControl[];
} {
  const created: FakeSocketControl[] = [];
  const manager = new AttachManager({
    bufferCacheCap,
    createSocket: (sessionName, events, chatId) => {
      const socket = new FakeSocketControl(sessionName, events, chatId);
      created.push(socket);
      return socket;
    },
  });
  return { manager, created };
}

describe("AttachManager single-active invariant", () => {
  it("creates and connects one socket per attach", () => {
    const { manager, created } = createManager();
    const { events } = recordingEvents();
    manager.attach("alpha", events);
    expect(created).toHaveLength(1);
    expect(created[0]?.connected).toBe(1);
    expect(manager.activeSessionName).toBe("alpha");
  });

  it("forwards optional canonical Chat authorization context to the socket", () => {
    const { manager, created } = createManager();
    manager.attach("alpha", recordingEvents().events, undefined, "chat_selected");

    expect(created[0]?.chatId).toBe("chat_selected");
    expect(created[0]?.connected).toBe(1);
  });

  it("attaching B detaches and disposes A's socket", () => {
    const { manager, created } = createManager();
    manager.attach("alpha", recordingEvents().events);
    manager.attach("beta", recordingEvents().events);
    expect(created).toHaveLength(2);
    expect(created[0]?.detached).toBe(1);
    expect(created[0]?.disposedCount).toBe(1);
    expect(created[1]?.detached).toBe(0);
    expect(created[1]?.disposedCount).toBe(0);
    expect(created[1]?.connected).toBe(1);
    expect(manager.activeSessionName).toBe("beta");
  });

  it("re-attaching the same session replaces the socket", () => {
    const { manager, created } = createManager();
    manager.attach("alpha", recordingEvents().events);
    manager.attach("alpha", recordingEvents().events);
    expect(created).toHaveLength(2);
    expect(created[0]?.disposedCount).toBe(1);
    expect(manager.activeSessionName).toBe("alpha");
  });
});

describe("AttachManager generation guard", () => {
  it("forwards events from the active socket", () => {
    const { manager, created } = createManager();
    const recorder = recordingEvents();
    manager.attach("alpha", recorder.events);
    created[0]?.events.onState("attached");
    created[0]?.events.onOutput("hi", 1);
    created[0]?.events.onGap();
    created[0]?.events.onExit(0);
    expect(recorder.calls.states).toEqual(["attached"]);
    expect(recorder.calls.outputs).toEqual([{ data: "hi", seq: 1 }]);
    expect(recorder.calls.gaps).toBe(1);
    expect(recorder.calls.exits).toEqual([0]);
  });

  it("drops stale events from a previous generation after switching", () => {
    const { manager, created } = createManager();
    const recorderA = recordingEvents();
    const recorderB = recordingEvents();
    manager.attach("alpha", recorderA.events);
    manager.attach("beta", recorderB.events);

    created[0]?.events.onState("ended");
    created[0]?.events.onOutput("stale", 9);
    created[0]?.events.onGap();
    created[0]?.events.onExit(1);
    expect(recorderA.calls.states).toHaveLength(0);
    expect(recorderA.calls.outputs).toHaveLength(0);
    expect(recorderA.calls.gaps).toBe(0);
    expect(recorderA.calls.exits).toHaveLength(0);

    created[1]?.events.onOutput("live", 1);
    expect(recorderB.calls.outputs).toEqual([{ data: "live", seq: 1 }]);
  });

  it("routes write and resize through the active socket and ignores stale attachments", () => {
    const { manager, created } = createManager();
    const a = manager.attach("alpha", recordingEvents().events);
    a.write("first");
    a.writeBinary("\x1b]10;?\x07");
    a.resize(80, 24);
    expect(created[0]?.inputs).toEqual(["first"]);
    expect(created[0]?.binaryInputs).toEqual(["\x1b]10;?\x07"]);
    expect(created[0]?.resizes).toEqual([{ cols: 80, rows: 24 }]);

    const b = manager.attach("beta", recordingEvents().events);
    a.write("stale");
    a.writeBinary("stale-binary");
    a.resize(100, 30);
    expect(created[0]?.inputs).toEqual(["first"]);
    expect(created[0]?.binaryInputs).toEqual(["\x1b]10;?\x07"]);
    expect(created[0]?.resizes).toEqual([{ cols: 80, rows: 24 }]);

    b.write("live");
    b.writeBinary("live-binary");
    expect(created[1]?.inputs).toEqual(["live"]);
    expect(created[1]?.binaryInputs).toEqual(["live-binary"]);
    expect(b.sessionName).toBe("beta");
  });
});

describe("AttachManager buffer cache (LRU)", () => {
  // Fault detected (Greptile, #3569): a finished terminal's screen went with its pane's manager,
  // so coming back to it showed a blank pane (the core cannot attach a finished terminal).
  it("keeps a shared screen past the manager that saved it, within the shared cap", () => {
    const shared = new Map<string, string>();
    const first = new AttachManager({ createSocket: () => { throw new Error("unused"); }, sharedBuffers: shared, bufferCacheCap: 2 });
    first.cacheBuffer("local:t1", "screen-1");
    first.dispose();
    const second = new AttachManager({ createSocket: () => { throw new Error("unused"); }, sharedBuffers: shared, bufferCacheCap: 2 });
    expect(second.getCachedBuffer("local:t1")).toBe("screen-1");
    second.cacheBuffer("local:t2", "screen-2");
    second.cacheBuffer("local:t3", "screen-3");
    expect(shared.size).toBe(2);
    expect(second.getCachedBuffer("local:t1")).toBeNull();
    // A manager with its own screens still clears them when disposed.
    const own = new AttachManager({ createSocket: () => { throw new Error("unused"); } });
    own.cacheBuffer("a", "x");
    own.dispose();
    expect(own.getCachedBuffer("a")).toBeNull();
  });
  it("returns null for unknown sessions", () => {
    const { manager } = createManager();
    expect(manager.getCachedBuffer("nope")).toBeNull();
  });

  it("evicts the oldest entry past the cap", () => {
    const { manager } = createManager(2);
    manager.cacheBuffer("a", "buf-a");
    manager.cacheBuffer("b", "buf-b");
    manager.cacheBuffer("c", "buf-c");
    expect(manager.getCachedBuffer("a")).toBeNull();
    expect(manager.getCachedBuffer("b")).toBe("buf-b");
    expect(manager.getCachedBuffer("c")).toBe("buf-c");
  });

  it("getCachedBuffer refreshes recency", () => {
    const { manager } = createManager(2);
    manager.cacheBuffer("a", "buf-a");
    manager.cacheBuffer("b", "buf-b");
    expect(manager.getCachedBuffer("a")).toBe("buf-a");
    manager.cacheBuffer("c", "buf-c");
    expect(manager.getCachedBuffer("b")).toBeNull();
    expect(manager.getCachedBuffer("a")).toBe("buf-a");
    expect(manager.getCachedBuffer("c")).toBe("buf-c");
  });

  it("cacheBuffer on an existing key updates the value and refreshes recency", () => {
    const { manager } = createManager(2);
    manager.cacheBuffer("a", "old-a");
    manager.cacheBuffer("b", "buf-b");
    manager.cacheBuffer("a", "new-a");
    manager.cacheBuffer("c", "buf-c");
    expect(manager.getCachedBuffer("b")).toBeNull();
    expect(manager.getCachedBuffer("a")).toBe("new-a");
  });

  it("defaults the cap to 8", () => {
    const { manager } = createManager();
    for (let i = 1; i <= 9; i += 1) {
      manager.cacheBuffer(`s${i}`, `buf-${i}`);
    }
    expect(manager.getCachedBuffer("s1")).toBeNull();
    for (let i = 2; i <= 9; i += 1) {
      expect(manager.getCachedBuffer(`s${i}`)).toBe(`buf-${i}`);
    }
  });
});

describe("AttachManager detachActive and releaseSession", () => {
  it("detachActive detaches, disposes, and clears the active session", () => {
    const { manager, created } = createManager();
    manager.attach("alpha", recordingEvents().events);
    manager.detachActive();
    expect(created[0]?.detached).toBe(1);
    expect(created[0]?.disposedCount).toBe(1);
    expect(manager.activeSessionName).toBeNull();
    manager.detachActive();
    expect(created[0]?.detached).toBe(1);
  });

  it("releaseSession drops the cache and detaches when active", () => {
    const { manager, created } = createManager();
    manager.attach("alpha", recordingEvents().events);
    manager.cacheBuffer("alpha", "buf");
    manager.releaseSession("alpha");
    expect(manager.getCachedBuffer("alpha")).toBeNull();
    expect(created[0]?.detached).toBe(1);
    expect(created[0]?.disposedCount).toBe(1);
    expect(manager.activeSessionName).toBeNull();
  });

  it("releaseSession of an inactive session leaves the active attachment alone", () => {
    const { manager, created } = createManager();
    manager.attach("alpha", recordingEvents().events);
    manager.cacheBuffer("beta", "buf-b");
    manager.releaseSession("beta");
    expect(manager.getCachedBuffer("beta")).toBeNull();
    expect(created[0]?.detached).toBe(0);
    expect(manager.activeSessionName).toBe("alpha");
  });
});

describe("AttachManager dispose", () => {
  it("disposes the active socket, clears the cache, and drops stale events", () => {
    const { manager, created } = createManager();
    const recorder = recordingEvents();
    manager.attach("alpha", recorder.events);
    manager.cacheBuffer("beta", "buf-b");
    manager.dispose();

    expect(created[0]?.detached).toBe(1);
    expect(created[0]?.disposedCount).toBe(1);
    expect(manager.activeSessionName).toBeNull();
    expect(manager.getCachedBuffer("beta")).toBeNull();

    created[0]?.events.onOutput("stale", 1);
    expect(recorder.calls.outputs).toHaveLength(0);
  });

  it("rejects attach after dispose", () => {
    const { manager } = createManager();
    manager.dispose();
    expect(() => manager.attach("alpha", recordingEvents().events)).toThrow(/disposed/);
  });
});

describe("AttachManager warm attachments (most recently used, bounded)", () => {
  function warmManager(liveSocketCap = 3) {
    const created: FakeSocketControl[] = [];
    const focuses: Array<{ session: string; focused: boolean }> = [];
    const manager = new AttachManager({
      liveSocketCap,
      createSocket: (sessionName, events, chatId) => {
        const socket = new FakeSocketControl(sessionName, events, chatId);
        Object.assign(socket, { focus: (focused: boolean) => focuses.push({ session: sessionName, focused }) });
        created.push(socket);
        return socket;
      },
    });
    return { manager, created, focuses };
  }
  const live = (socket: FakeSocketControl | undefined) => socket !== undefined && socket.disposedCount === 0;

  it("keeps up to three most recently used attachments live and closes the least recently used beyond that", () => {
    const { manager, created } = warmManager();
    for (const name of ["alpha", "beta", "gamma"]) {
      manager.attach(name, recordingEvents().events, undefined, undefined, { viewKey: `view-${name}` }).park();
    }
    expect(created.map(live)).toEqual([true, true, true]);

    manager.attach("delta", recordingEvents().events, undefined, undefined, { viewKey: "view-delta" });

    expect(created.map(live)).toEqual([false, true, true, true]);
    expect(created[0]?.detached).toBe(1);
    expect(manager.activeSessionName).toBe("delta");
  });

  it("switching back to a warm tab reuses its socket and replays its live state", async () => {
    const { manager, created } = warmManager();
    const first = manager.attach("alpha", recordingEvents().events, undefined, undefined, { viewKey: "view-alpha" });
    created[0]?.events.onState("attached");
    created[0]?.events.onOwnershipChange?.("writer");
    created[0]?.events.onNativeScrollSupported?.(true);
    first.park();
    manager.attach("beta", recordingEvents().events, undefined, undefined, { viewKey: "view-beta" }).park();

    const ownership: string[] = [];
    const scrollSupport: boolean[] = [];
    const { calls, events } = recordingEvents();
    const again = manager.attach("alpha", {
      ...events,
      onOwnershipChange: (role) => ownership.push(role),
      onNativeScrollSupported: (supported) => scrollSupport.push(supported),
    }, { cols: 100, rows: 30 }, undefined, { viewKey: "view-alpha" });
    await Promise.resolve();

    expect(created).toHaveLength(2);
    expect(created[0]?.connected).toBe(1);
    expect(created[0]?.resizes).toEqual([]);
    expect(calls.states).toEqual(["attached"]);
    expect(ownership).toEqual(["writer"]);
    expect(scrollSupport).toEqual([true]);
    again.write("ls\r");
    expect(created[0]?.inputs).toEqual(["ls\r"]);
    expect(manager.activeSessionName).toBe("alpha");
  });

  it("replays a resumed tab's state only once the view holds the returned attachment", async () => {
    const { manager, created } = warmManager();
    const first = manager.attach("alpha", recordingEvents().events, undefined, undefined, { viewKey: "view-alpha" });
    created[0]?.events.onState("attached");
    created[0]?.events.onNativeScrollSupported?.(true);
    first.park();

    let view: ReturnType<AttachManager["attach"]> | null = null;
    const { events } = recordingEvents();
    view = manager.attach("alpha", {
      ...events,
      // A view queries its native scroll state through the attachment it was handed.
      onNativeScrollSupported: () => view?.scroll?.({ type: "scroll-query" }),
    }, undefined, undefined, { viewKey: "view-alpha" });
    await Promise.resolve();

    expect(created[0]?.scrolls).toEqual([{ type: "scroll-query" }]);
  });

  it("does not replay into a view that was parked again before the replay ran", async () => {
    const { manager, created } = warmManager();
    const first = manager.attach("alpha", recordingEvents().events, undefined, undefined, { viewKey: "view-alpha" });
    created[0]?.events.onState("attached");
    first.park();

    const stale = recordingEvents();
    manager.attach("alpha", stale.events, undefined, undefined, { viewKey: "view-alpha" }).park();
    const current = recordingEvents();
    manager.attach("alpha", current.events, undefined, undefined, { viewKey: "view-alpha" });
    await Promise.resolve();

    expect(stale.calls.states).toEqual([]);
    expect(current.calls.states).toEqual(["attached"]);
  });

  it("releases a parked tab's size request so the active tab can shrink the shared grid", () => {
    const { manager, created } = warmManager();
    const first = manager.attach("alpha", recordingEvents().events, { cols: 200, rows: 60 }, undefined, { viewKey: "view-alpha" });
    first.park();
    expect(created[0]?.sizeReleases).toBe(1);

    manager.attach("beta", recordingEvents().events, { cols: 80, rows: 24 }, undefined, { viewKey: "view-beta" });
    const again = manager.attach("alpha", recordingEvents().events, undefined, undefined, { viewKey: "view-alpha" });
    again.resize(120, 40);
    expect(created[0]?.resizes).toEqual([{ cols: 200, rows: 60 }, { cols: 120, rows: 40 }]);
    expect(created[1]?.sizeReleases).toBe(1);
  });

  it("keeps streaming output to a parked view but never forwards its input or size", () => {
    const { manager, created, focuses } = warmManager();
    const { calls, events } = recordingEvents();
    const attachment = manager.attach("alpha", events, undefined, undefined, { viewKey: "view-alpha" });
    attachment.park();

    created[0]?.events.onOutput("background", 4);
    attachment.write("x");
    attachment.resize(90, 20);

    expect(calls.outputs).toEqual([{ data: "background", seq: 4 }]);
    expect(created[0]?.inputs).toEqual([]);
    expect(created[0]?.resizes).toEqual([]);
    expect(focuses).toEqual([{ session: "alpha", focused: false }]);
  });

  it.each([
    { name: "another view", viewKey: "view-other", mutate: () => undefined },
    { name: "an observer", viewKey: "view-alpha", mutate: (socket: FakeSocketControl) => socket.events.onOwnershipChange?.("observer") },
    { name: "an ended session", viewKey: "view-alpha", mutate: (socket: FakeSocketControl) => socket.events.onState("ended") },
    { name: "a lease retry", viewKey: "view-alpha", epoch: 1, mutate: () => undefined },
  ])("does not reuse a warm socket for $name and keeps one live socket per session", ({ viewKey, epoch, mutate }) => {
    const { manager, created } = warmManager();
    manager.attach("alpha", recordingEvents().events, undefined, undefined, { viewKey: "view-alpha" }).park();
    mutate(created[0]!);

    manager.attach("alpha", recordingEvents().events, undefined, undefined, { viewKey, epoch });

    expect(created).toHaveLength(2);
    expect(live(created[0])).toBe(false);
    expect(created[1]?.connected).toBe(1);
  });

  it("closes a parked socket when its view goes away, on release, and on dispose", () => {
    const { manager, created } = warmManager();
    manager.attach("alpha", recordingEvents().events, undefined, undefined, { viewKey: "view-alpha" }).park();
    manager.attach("beta", recordingEvents().events, undefined, undefined, { viewKey: "view-beta" }).park();
    manager.attach("gamma", recordingEvents().events, undefined, undefined, { viewKey: "view-gamma" });

    manager.closeSession("alpha", "view-other");
    expect(live(created[0])).toBe(true);
    manager.closeSession("alpha", "view-alpha");
    expect(live(created[0])).toBe(false);
    manager.releaseSession("beta");
    expect(live(created[1])).toBe(false);
    manager.dispose();
    expect(live(created[2])).toBe(false);
  });

  it("keeps the single-socket rule when no view key is given", () => {
    const { manager, created } = warmManager();
    manager.attach("alpha", recordingEvents().events).park();
    expect(live(created[0])).toBe(false);
  });
});
