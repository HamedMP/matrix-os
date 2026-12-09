import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installShortcuts } from "@desktop/main/shortcuts/install-shortcuts";
import { RECORDING_GUARD_MS } from "@desktop/main/shortcuts/shortcut-service";

type Listener = (...args: unknown[]) => void;

function emitter() {
  const listeners = new Map<string, Listener[]>();
  return {
    listeners,
    on: vi.fn((event: string, listener: Listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    }),
    removeListener: vi.fn((event: string, listener: Listener) => {
      listeners.set(event, (listeners.get(event) ?? []).filter((candidate) => candidate !== listener));
    }),
    emit(event: string, ...args: unknown[]) { for (const listener of listeners.get(event) ?? []) listener(...args); },
    count(event: string) { return listeners.get(event)?.length ?? 0; },
  };
}

function fakeContents(type = "window") {
  const events = emitter();
  return {
    getType: vi.fn(() => type),
    send: vi.fn(),
    isDestroyed: vi.fn(() => false),
    on: events.on,
    removeListener: events.removeListener,
    setIgnoreMenuShortcuts: vi.fn(),
    events,
  };
}
type FakeContents = ReturnType<typeof fakeContents>;

function fakeWindow() {
  const events = emitter();
  const webContents = fakeContents();
  return {
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    on: events.on,
    removeListener: events.removeListener,
    webContents,
    events,
    emit(event: string) { events.emit(event); },
    emitContents(event: string, ...args: unknown[]) { webContents.events.emit(event, ...args); },
  };
}
type FakeWindow = ReturnType<typeof fakeWindow>;

function fakeApp() {
  const events = emitter();
  return {
    on: events.on,
    removeListener: events.removeListener,
    events,
    create(win: FakeWindow) { events.emit("browser-window-created", {}, win); },
    createContents(contents: FakeContents) { events.emit("web-contents-created", {}, contents); },
  };
}

function fakeStore(initial: unknown = null) {
  return { get: vi.fn(async () => initial), set: vi.fn(async () => undefined) };
}

async function setup(options: {
  main?: FakeWindow | null; terminal?: FakeWindow | null; stored?: unknown; platform?: NodeJS.Platform;
} = {}) {
  const app = fakeApp();
  const store = fakeStore(options.stored ?? null);
  let main = options.main === undefined ? fakeWindow() : options.main;
  const terminal = options.terminal === undefined ? fakeWindow() : options.terminal;
  const run = vi.fn();
  const release = vi.fn();
  const installed = await installShortcuts({
    app: app as never,
    store: store as never,
    platform: options.platform ?? "darwin",
    mainWindow: () => main as never,
    terminalWindow: () => terminal as never,
    run,
    release,
  });
  return { app, store, main, terminal, run, release, installed, setMain(win: FakeWindow | null) { main = win; } };
}

const MAIN_FRAME_NAVIGATION = { isMainFrame: true, isSameDocument: false };
const CTRL_TAB = {
  type: "keyDown", key: "Tab", code: "Tab", meta: false, control: true, alt: false, shift: false, isAutoRepeat: false,
};
const F6 = { ...CTRL_TAB, key: "F6", code: "F6", control: false };

function press(contents: FakeContents, input: typeof CTRL_TAB) {
  const event = { preventDefault: vi.fn() };
  contents.events.emit("before-input-event", event, input);
  return event.preventDefault;
}

const CHANGE = { version: 1 as const, overrides: { "app.close": ["F6"] } };

describe("installShortcuts", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("loads the stored overrides before returning", async () => {
    const { installed } = await setup({ stored: CHANGE });
    expect(installed.service.snapshot().effective["app.close"]).toEqual(["F6"]);
  });

  it("broadcasts changes to the main and Terminal windows", async () => {
    const { installed, main, terminal } = await setup();
    const snapshot = await installed.service.set(CHANGE);
    expect(main?.webContents.send).toHaveBeenCalledWith("shortcuts:changed", snapshot);
    expect(terminal?.webContents.send).toHaveBeenCalledWith("shortcuts:changed", snapshot);
  });

  it("skips absent and destroyed windows and isolates a failed send", async () => {
    const main = fakeWindow();
    main.isDestroyed.mockReturnValue(true);
    const { installed } = await setup({ main, terminal: null });
    await expect(installed.service.set(CHANGE)).resolves.toBeDefined();
    expect(main.webContents.send).not.toHaveBeenCalled();

    const failing = fakeWindow();
    failing.webContents.send.mockImplementation(() => { throw new Error("render frame disposed"); });
    const terminal = fakeWindow();
    const second = await setup({ main: failing, terminal });
    await expect(second.installed.service.set(CHANGE)).resolves.toBeDefined();
    expect(terminal.webContents.send).toHaveBeenCalledTimes(1);
  });

  it("stops recording when the main window blurs or navigates", async () => {
    const { app, main, installed } = await setup();
    app.create(main!);

    installed.service.setRecording(main!.webContents, true);
    main!.emit("blur");
    expect(main!.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);

    installed.service.setRecording(main!.webContents, true);
    main!.emitContents("did-start-navigation", MAIN_FRAME_NAVIGATION);
    expect(main!.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
    expect(main!.webContents.setIgnoreMenuShortcuts).toHaveBeenCalledTimes(4);
  });

  it("keeps recording through subframe and same-document navigations", async () => {
    const { app, main, installed } = await setup();
    app.create(main!);
    installed.service.setRecording(main!.webContents, true);
    main!.emitContents("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    main!.emitContents("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(installed.service.isRecording()).toBe(true);
    expect(main!.webContents.setIgnoreMenuShortcuts).toHaveBeenCalledTimes(1);
  });

  it("leaves windows other than the main window alone", async () => {
    const { app, terminal } = await setup();
    app.create(terminal!);
    terminal!.emit("blur");
    terminal!.emitContents("did-start-navigation", MAIN_FRAME_NAVIGATION);
    expect(terminal!.webContents.setIgnoreMenuShortcuts).not.toHaveBeenCalled();
  });

  it("stops watching new windows and clears the recording guard on dispose", async () => {
    vi.useFakeTimers();
    const { app, main, installed } = await setup();
    installed.service.setRecording(main!.webContents, true);
    installed.dispose();
    vi.advanceTimersByTime(RECORDING_GUARD_MS);
    expect(app.events.count("browser-window-created")).toBe(0);
    expect(app.events.count("web-contents-created")).toBe(0);
    expect(main!.webContents.setIgnoreMenuShortcuts).toHaveBeenCalledTimes(1);
  });

  it("detaches window listeners on dispose", async () => {
    const { app, main, installed } = await setup();
    app.create(main!);
    installed.dispose();
    expect(main!.events.count("blur")).toBe(0);
    expect(main!.events.count("closed")).toBe(0);
    expect(main!.webContents.events.count("did-start-navigation")).toBe(0);
  });

  it("does not touch a window after it closes, because Electron throws on a destroyed window", async () => {
    const { app, terminal, installed } = await setup();
    app.create(terminal!);
    // What Electron does once "closed" fires: every access throws.
    terminal!.isDestroyed.mockReturnValue(true);
    Object.defineProperty(terminal!, "webContents", {
      get() { throw new TypeError("Object has been destroyed"); },
    });
    terminal!.removeListener.mockImplementation(() => { throw new TypeError("Object has been destroyed"); });
    expect(() => terminal!.emit("closed")).not.toThrow();
    expect(() => installed.dispose()).not.toThrow();
  });

  it("runs a bound action from any web contents and stops the page from seeing the key", async () => {
    const { app, run } = await setup();
    const contents = fakeContents();
    app.createContents(contents);
    const preventDefault = press(contents, CTRL_TAB);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("app.next");
    expect(press(contents, F6)).not.toHaveBeenCalled();
  });

  // Spec 2706: Ctrl+Tab and Cmd+digits step through the Terminal window's own tabs and terminals there.
  it("leaves the Terminal window's own keys to that window", async () => {
    const { app, run, terminal } = await setup();
    app.createContents(terminal!.webContents);
    expect(press(terminal!.webContents, CTRL_TAB)).not.toHaveBeenCalled();
    expect(press(terminal!.webContents, { ...CTRL_TAB, key: "1", code: "Digit1", control: false, meta: true })).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    const other = fakeContents();
    app.createContents(other);
    press(other, CTRL_TAB);
    expect(run).toHaveBeenCalledWith("app.next");
  });

  // ENG-521: a key moved onto a Terminal window command in Shortcuts settings belongs to that window there.
  it("follows the Terminal window's keys as set in Shortcuts settings", async () => {
    const TILE_LEFT = { ...CTRL_TAB, key: "ArrowLeft", code: "ArrowLeft", shift: true };
    const { app, run, terminal, installed } = await setup();
    app.createContents(terminal!.webContents);
    press(terminal!.webContents, TILE_LEFT);
    expect(run).toHaveBeenLastCalledWith("app.tile-left");
    run.mockClear();
    await installed.service.set({ version: 1, overrides: { "terminal-window.focus-left": ["Ctrl+Shift+Left"] } });
    expect(press(terminal!.webContents, TILE_LEFT)).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("does not watch DevTools web contents", async () => {
    const { app, run } = await setup();
    const devtools = fakeContents("devtools");
    app.createContents(devtools);
    expect(devtools.events.count("before-input-event")).toBe(0);
    press(devtools, CTRL_TAB);
    expect(run).not.toHaveBeenCalled();
  });

  it("leaves keys outside the Apps group to the page, so an app can claim Cmd+N", async () => {
    const { app, run } = await setup();
    const contents = fakeContents();
    app.createContents(contents);
    expect(press(contents, { ...CTRL_TAB, key: "n", code: "KeyN", meta: true, control: false })).not.toHaveBeenCalled();
    expect(press(contents, { ...CTRL_TAB, key: "T", code: "KeyT", meta: true, control: false, alt: true, shift: true }))
      .not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("does not take the Terminal window key on Windows", async () => {
    const { app, run } = await setup({ platform: "win32" });
    const contents = fakeContents();
    app.createContents(contents);
    expect(press(contents, { ...CTRL_TAB, key: "T", code: "KeyT", alt: true, shift: true })).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("matches the bindings saved after install", async () => {
    const { app, run, installed } = await setup();
    const contents = fakeContents();
    app.createContents(contents);
    await installed.service.set(CHANGE);
    press(contents, F6);
    expect(run).toHaveBeenCalledWith("app.close");
  });

  it("lets keys through while a shortcut is being recorded", async () => {
    const { app, main, run, installed } = await setup();
    const contents = fakeContents();
    app.createContents(contents);
    installed.service.setRecording(main!.webContents, true);
    expect(press(contents, CTRL_TAB)).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  describe("keys a focused Terminal claims", () => {
    const TILE_LEFT = { ...CTRL_TAB, key: "ArrowLeft", code: "ArrowLeft", shift: true };

    async function claimed(window: "main" | "terminal") {
      const harness = await setup();
      const win = harness[window]!;
      harness.app.create(win);
      harness.app.createContents(win.webContents);
      harness.installed.service.setTerminalClaims(win.webContents, ["Ctrl+Shift+Left"]);
      return { ...harness, win };
    }

    it.each(["main", "terminal"] as const)("leaves a claimed key to the %s window's Terminal and runs nothing", async (window) => {
      const { win, run } = await claimed(window);
      expect(press(win.webContents, TILE_LEFT)).not.toHaveBeenCalled();
      // No action runs, so the Terminal window keeps focus: menu routing never sees the key.
      expect(run).not.toHaveBeenCalled();
      // An Apps key the window does not use still runs (Ctrl+Tab belongs to the Terminal window's own tabs).
      expect(press(win.webContents, { ...CTRL_TAB, key: "m", code: "KeyM", control: false, meta: true })).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledWith("app.minimize");
    });

    it("still arranges apps from other web contents while a Terminal claims the key", async () => {
      const { app, run } = await claimed("main");
      const view = fakeContents();
      app.createContents(view);
      expect(press(view, TILE_LEFT)).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledWith("app.tile-left");
    });

    it.each([
      ["the window blurs", (win: FakeWindow) => win.emit("blur")],
      ["the page navigates", (win: FakeWindow) => win.emitContents("did-start-navigation", MAIN_FRAME_NAVIGATION)],
      ["the window closes", (win: FakeWindow) => win.emit("closed")],
      ["the web contents is destroyed", (win: FakeWindow) => win.emitContents("destroyed")],
    ])("ends the claim when %s", async (_case, end) => {
      const { win, run, installed } = await claimed("terminal");
      end(win);
      expect(installed.service.isTerminalClaimed(win.webContents, "Ctrl+Shift+Left")).toBe(false);
      expect(press(win.webContents, TILE_LEFT)).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledWith("app.tile-left");
    });

    it("keeps the claim through subframe and same-document navigations", async () => {
      const { win, installed } = await claimed("main");
      win.emitContents("did-start-navigation", { isMainFrame: false, isSameDocument: false });
      win.emitContents("did-start-navigation", { isMainFrame: true, isSameDocument: true });
      expect(installed.service.isTerminalClaimed(win.webContents, "Ctrl+Shift+Left")).toBe(true);
    });

    it("clears claims on a closed window without touching it", async () => {
      const { terminal, installed } = await claimed("terminal");
      const contents = terminal!.webContents;
      terminal!.isDestroyed.mockReturnValue(true);
      Object.defineProperty(terminal!, "webContents", {
        get() { throw new TypeError("Object has been destroyed"); },
      });
      expect(() => terminal!.emit("closed")).not.toThrow();
      expect(installed.service.isTerminalClaimed(contents, "Ctrl+Shift+Left")).toBe(false);
    });

    it("still stands down while a shortcut is being recorded", async () => {
      const { win, main, run, installed } = await claimed("main");
      installed.service.setTerminalClaims(win.webContents, []);
      installed.service.setRecording(main!.webContents, true);
      expect(press(win.webContents, TILE_LEFT)).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });

    it("drops every claim on dispose", async () => {
      const { win, installed } = await claimed("main");
      installed.dispose();
      expect(installed.service.isTerminalClaimed(win.webContents, "Ctrl+Shift+Left")).toBe(false);
    });
  });

  describe("hold to talk", () => {
    const TALK = { ...CTRL_TAB, key: " ", code: "Space", control: false, meta: true, shift: true };
    const TALK_UP = { ...TALK, type: "keyUp" };

    async function holding(window: "main" | "terminal" = "main") {
      const harness = await setup();
      const win = harness[window]!;
      harness.app.create(harness.main!);
      harness.app.create(harness.terminal!);
      harness.app.createContents(harness.main!.webContents);
      harness.app.createContents(harness.terminal!.webContents);
      press(win.webContents, TALK);
      expect(harness.run).toHaveBeenCalledExactlyOnceWith("voice.talk");
      return { ...harness, win };
    }

    it("reports the release of the held talk key, once, and keeps the key from the page", async () => {
      const { win, run, release } = await holding();
      expect(release).not.toHaveBeenCalled();
      expect(press(win.webContents, TALK_UP)).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledExactlyOnceWith("voice.talk");
      press(win.webContents, TALK_UP);
      expect(release).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it.each(["linux", "win32"] as const)("reports both phases of a saved Ctrl+G talk shortcut on %s unless the Terminal claims it", async (platform) => {
      const { app, main, installed, run, release } = await setup({ platform });
      const contents = main!.webContents;
      app.create(main!);
      app.createContents(contents);
      await installed.service.set({ version: 1, overrides: { "voice.talk": ["Ctrl+G"] } });
      const down = { ...CTRL_TAB, key: "g", code: "KeyG" };
      const up = { ...down, type: "keyUp" };

      installed.service.setTerminalClaims(contents, ["Ctrl+G"]);
      expect(press(contents, down)).not.toHaveBeenCalled();
      expect(press(contents, up)).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();

      installed.service.setTerminalClaims(contents, ["Ctrl+H"]);
      expect(press(contents, down)).toHaveBeenCalledOnce();
      expect(press(contents, { ...down, isAutoRepeat: true })).toHaveBeenCalledOnce();
      expect(run).toHaveBeenCalledExactlyOnceWith("voice.talk");
      expect(release).not.toHaveBeenCalled();
      expect(press(contents, up)).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledExactlyOnceWith("voice.talk");
    });

    it("does not report the release of a key that is not a hold", async () => {
      const { app, release } = await setup();
      const contents = fakeContents();
      app.createContents(contents);
      press(contents, CTRL_TAB);
      press(contents, { ...CTRL_TAB, type: "keyUp" });
      expect(release).not.toHaveBeenCalled();
    });

    it("ends the hold when the window loses focus before the key is released", async () => {
      const { win, release } = await holding();
      win.emit("blur");
      expect(release).toHaveBeenCalledExactlyOnceWith("voice.talk");
      // The key-up that arrives after focus returns is not a second release.
      expect(press(win.webContents, TALK_UP)).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledTimes(1);
    });

    // A press in the Terminal window brings the main window forward; the key-up then arrives there.
    it("keeps the hold when the press moved focus to the main window", async () => {
      const { main, terminal, release } = await holding("terminal");
      main!.isFocused.mockReturnValue(true);
      terminal!.emit("blur");
      expect(release).not.toHaveBeenCalled();
      press(main!.webContents, TALK_UP);
      expect(release).toHaveBeenCalledExactlyOnceWith("voice.talk");
    });

    // Where the blur fires inside the press, before the main window reports focus, the release must not overtake the press.
    it("does not report a release when running the press itself blurs the window", async () => {
      const { app, main, terminal, run, release } = await setup();
      app.create(terminal!);
      app.createContents(main!.webContents);
      app.createContents(terminal!.webContents);
      run.mockImplementationOnce(() => terminal!.emit("blur"));
      press(terminal!.webContents, TALK);
      expect(release).not.toHaveBeenCalled();
      press(main!.webContents, TALK_UP);
      expect(release).toHaveBeenCalledExactlyOnceWith("voice.talk");
    });

    it("ends a hold started in another window when focus leaves it and the main window is gone", async () => {
      const { main, terminal, release, setMain } = await holding("terminal");
      main!.isFocused.mockReturnValue(true);
      main!.isDestroyed.mockReturnValue(true);
      terminal!.emit("blur");
      expect(release).toHaveBeenCalledTimes(1);
      setMain(null);
      press(terminal!.webContents, TALK);
      terminal!.emit("blur");
      expect(release).toHaveBeenCalledTimes(2);
    });

    it("reports nothing when a window loses focus with no key held", async () => {
      const { app, main, release } = await setup();
      app.create(main!);
      main!.emit("blur");
      expect(release).not.toHaveBeenCalled();
    });
  });

  it("detaches the key matcher on dispose and forgets destroyed web contents", async () => {
    const { app, run, installed } = await setup();
    const live = fakeContents();
    const destroyed = fakeContents();
    app.createContents(live);
    app.createContents(destroyed);
    destroyed.removeListener.mockImplementation(() => { throw new TypeError("Object has been destroyed"); });
    expect(() => destroyed.events.emit("destroyed")).not.toThrow();
    installed.dispose();
    expect(live.events.count("before-input-event")).toBe(0);
    expect(live.events.count("destroyed")).toBe(0);
    press(live, CTRL_TAB);
    expect(run).not.toHaveBeenCalled();
  });
});
