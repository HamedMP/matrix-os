import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { studioCsp } from "./csp";
import {
  createStateSaver, loadAppearance, loadWindowState, restorableBounds, saveAppearance, saveWindowState, type WindowState,
} from "./window-state";

const state: WindowState = { x: 100, y: 80, width: 1440, height: 900, maximized: false, fullScreen: false };
const laptop = { x: 0, y: 0, width: 1512, height: 944 };

describe("restorableBounds", () => {
  it("restores onto a display that is still there", () => {
    expect(restorableBounds(state, [laptop])).toEqual(state);
  });
  it("drops a window whose display was unplugged", () => {
    expect(restorableBounds({ ...state, x: 3000 }, [laptop])).toBeNull();
    expect(restorableBounds(null, [laptop])).toBeNull();
  });
});

describe("window state file", () => {
  let dir = "";
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  it("round-trips and ignores a corrupt file", async () => {
    dir = await mkdtemp(join(tmpdir(), "studio-ws-"));
    await saveWindowState(dir, state);
    expect(await loadWindowState(dir)).toEqual(state);
    await writeFile(join(dir, "window-state.json"), "{not json");
    expect(await loadWindowState(dir)).toBeNull();
  });

  it("remembers the page's theme for the next first paint", async () => {
    dir = await mkdtemp(join(tmpdir(), "studio-ws-"));
    expect(await loadAppearance(dir)).toBeNull();
    await saveAppearance(dir, "dark");
    expect(await loadAppearance(dir)).toBe("dark");
  });

  it("debounces saves and flushes the pending one", async () => {
    vi.useFakeTimers();
    const save = vi.fn(() => Promise.resolve());
    const saver = createStateSaver(save, 400);
    saver.schedule(); saver.schedule(); saver.schedule();
    expect(save).not.toHaveBeenCalled();
    saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
    saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("studioCsp", () => {
  it("scopes connections to the gateway origin, never broad wss:", () => {
    const csp = studioCsp({ dev: false, gatewayOrigin: "https://app.matrix-os.com" });
    expect(csp).toContain("connect-src 'self' https://app.matrix-os.com wss://app.matrix-os.com");
    expect(csp).not.toMatch(/connect-src[^;]*\swss:(\s|;|$)/);
    expect(csp).toContain("script-src 'self';");
  });
  it("allows the dev server's HMR socket and inline preamble only in dev", () => {
    const csp = studioCsp({ dev: true, gatewayOrigin: "http://localhost:4781", devOrigin: "http://localhost:5310" });
    expect(csp).toContain("ws://localhost:5310");
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
  });
});
