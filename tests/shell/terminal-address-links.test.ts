// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createShellTerminalDirectory, registerTerminalAddressLinks, TERMINAL_ADDRESS_OPEN_EVENT } from "../../shell/src/components/terminal/terminal-address-links";

const entry = (n: number, space = "main") => ({
  ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` },
  name: `tab ${n}`, space, number: n, localAddress: `${space}/${n}`, status: "running",
  statusAt: "2026-12-08T01:00:00.000Z", cwd: "", updatedAt: "2026-12-08T01:00:00.000Z",
});
const page = (entries: unknown[], nextCursor: string | null) =>
  new Response(JSON.stringify({ entries, nextCursor, observedAt: "2026-12-08T01:00:00.000Z" }), { status: 200 });

describe("shell terminal address directory", () => {
  it("follows directory pages and resolves only this computer's addresses", async () => {
    const request = vi.fn(async (path: string) => (path.includes("cursor=1") ? page([entry(2)], null) : page([entry(1)], "1")));
    const directory = createShellTerminalDirectory(request);
    await directory.refresh();
    expect(directory.resolve("main:main/1")?.name).toBe("tab 1");
    expect(directory.resolve("main:main/2")?.name).toBe("tab 2");
    expect(directory.resolve("other:main/1")).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("draws no links while studio_v2_terminals is off (the route answers 503)", async () => {
    const directory = createShellTerminalDirectory(async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }));
    await directory.refresh();
    expect(directory.resolve("main:main/1")).toBeUndefined();
  });

  it("activating a link asks the Terminal app to open that terminal and writes nothing", async () => {
    const directory = createShellTerminalDirectory(async () => page([entry(3)], null));
    await directory.refresh();
    let provider: { provideLinks(y: number, cb: (links: Array<{ activate(e: MouseEvent, t: string): void }> | undefined) => void): void } | undefined;
    const write = vi.fn();
    registerTerminalAddressLinks({
      registerLinkProvider: (p) => { provider = p as never; return { dispose: () => undefined }; },
      buffer: { active: { getLine: () => ({ translateToString: () => "jump to main:main/3" }) } },
    }, directory);
    const opened = vi.fn();
    window.addEventListener(TERMINAL_ADDRESS_OPEN_EVENT, (event) => opened((event as CustomEvent).detail));
    provider!.provideLinks(1, (links) => links![0]!.activate(new MouseEvent("click"), "main:main/3"));
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ sessionId: `tws_${"0".repeat(32)}:tt_${"3".padStart(32, "0")}` }));
    expect(write).not.toHaveBeenCalled();
  });
});
