import { describe, expect, it, vi } from "vitest";
import { createCombinedScreen } from "../../../packages/gateway/src/live-control/combined-screen.js";
import type { LiveScreen, ScreenReading } from "../../../packages/gateway/src/live-control/screen.js";

// Outcome: one session can work in the Browser's page and on the Matrix desktop,
// and a command only ever runs on the part of the screen it was planned against.
function part(name: string, phase: "ready" | "paused" = "ready") {
  let readings = 0;
  const screen = {
    observe: vi.fn(async (): Promise<ScreenReading> => ({ id: `${name}-${++readings}`, title: name, elements: [{ index: 0, role: "button", name: `${name} button` }] })),
    execute: vi.fn(async () => {}),
    phase: () => phase,
    receive: vi.fn(),
    close: vi.fn(async () => {}),
  } satisfies LiveScreen;
  return screen;
}
const signal = new AbortController().signal;

describe("a screen with a page and a desktop", () => {
  it("starts on the page and reads whichever part it was last told to show, saying which", async () => {
    const page = part("page"), desktop = part("desktop");
    const screen = createCombinedScreen({ page, desktop });
    expect(await screen.observe(signal)).toMatchObject({ id: "page-1", surface: "page" });
    expect(screen.show!("desktop")).toBe(true);
    expect(screen.show!("desktop")).toBe(false);
    expect(await screen.observe(signal)).toMatchObject({ id: "desktop-1", surface: "desktop" });
    expect(page.observe).toHaveBeenCalledOnce();
  });

  it("runs a command on the part its reading came from, and on neither once the view has moved", async () => {
    const page = part("page"), desktop = part("desktop");
    const screen = createCombinedScreen({ page, desktop });
    screen.show!("desktop");
    const reading = await screen.observe(signal);
    await screen.execute({ kind: "click", element: 0 }, { readingId: reading.id, element: reading.elements[0] }, signal);
    expect(desktop.execute).toHaveBeenCalledOnce();
    expect(page.execute).not.toHaveBeenCalled();
    const stale = await screen.observe(signal);
    screen.show!("page");
    await expect(screen.execute({ kind: "click", element: 0 }, { readingId: stale.id, element: stale.elements[0] }, signal)).rejects.toMatchObject({ code: "screen_changed" });
    expect(desktop.execute).toHaveBeenCalledOnce();
    expect(page.execute).not.toHaveBeenCalled();
  });

  it("is paused only while the owner holds the Browser and the page is what is shown", () => {
    const screen = createCombinedScreen({ page: part("page", "paused"), desktop: part("desktop") });
    expect(screen.phase()).toBe("paused");
    screen.show!("desktop");
    expect(screen.phase()).toBe("ready");
  });

  it("hands the client's answers to the desktop and closes both parts, even when one fails to close", async () => {
    const page = part("page"), desktop = part("desktop");
    desktop.close.mockRejectedValueOnce(new Error("gone"));
    const screen = createCombinedScreen({ page, desktop });
    screen.receive!({ type: "screen.failed", requestId: "sr_1", code: "unavailable" });
    expect(desktop.receive).toHaveBeenCalledWith({ type: "screen.failed", requestId: "sr_1", code: "unavailable" });
    await expect(screen.close()).rejects.toThrow("gone");
    expect(page.close).toHaveBeenCalledOnce();
  });
});
