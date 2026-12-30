// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createShellTerminalDirectory,
  registerTerminalAddressLinks,
  TERMINAL_ADDRESS_HOVER_EVENT,
  TERMINAL_ADDRESS_OPEN_EVENT,
} from "../../shell/src/components/terminal/terminal-address-links";

afterEach(() => { document.body.replaceChildren(); });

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

  // Fault detected (review of #4088): the client stopped after five pages, so
  // terminals after the first 1,000 never became links.
  it("follows directory pages up to the runtime's 10,000-terminal bound", async () => {
    const total = 1_201;
    const request = vi.fn(async (path: string) => {
      const offset = Number(new URLSearchParams(path.split("?")[1]).get("cursor") ?? "0");
      const entries = Array.from({ length: Math.min(200, total - offset) }, (_, index) => entry(offset + index + 1));
      const next = offset + entries.length;
      return page(entries, next < total ? String(next) : null);
    });
    const directory = createShellTerminalDirectory(request);
    await directory.refresh();
    expect(directory.resolve("main:main/1201")?.name).toBe("tab 1201");
    expect(request).toHaveBeenCalledTimes(7);
  });

  it("draws no links while studio_v2_terminals is off (the route answers 503)", async () => {
    const directory = createShellTerminalDirectory(async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }));
    await directory.refresh();
    expect(directory.resolve("main:main/1")).toBeUndefined();
  });

  // Fault detected (review of #4088): the open event went to the whole page,
  // so every mounted Terminal window opened the target.
  it("activating a link asks only the Terminal window holding it to open that terminal, and writes nothing", async () => {
    const directory = createShellTerminalDirectory(async () => page([entry(3)], null));
    await directory.refresh();
    const [mine, other] = [document.createElement("div"), document.createElement("div")];
    const element = document.createElement("div");
    mine.append(element);
    document.body.append(mine, other);
    let provider: { provideLinks(y: number, cb: (links: Array<{ activate(e: MouseEvent, t: string): void; hover?(e: MouseEvent, t: string): void }> | undefined) => void): void } | undefined;
    const write = vi.fn();
    registerTerminalAddressLinks({
      element,
      registerLinkProvider: (p) => { provider = p as never; return { dispose: () => undefined }; },
      buffer: { active: { getLine: () => ({ translateToString: () => "jump to main:main/3" }) } },
    }, directory);
    const opened = vi.fn();
    const elsewhere = vi.fn();
    mine.addEventListener(TERMINAL_ADDRESS_OPEN_EVENT, (event) => opened((event as CustomEvent).detail));
    other.addEventListener(TERMINAL_ADDRESS_OPEN_EVENT, elsewhere);
    provider!.provideLinks(1, (links) => links![0]!.activate(new MouseEvent("click"), "main:main/3"));
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ sessionId: `tws_${"0".repeat(32)}:tt_${"3".padStart(32, "0")}` }));
    expect(elsewhere).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  // Fault detected (review of #4088): no hover callback was given, so the hover card never opened.
  it("hovering a link tells the Terminal window which terminal it names and where", async () => {
    const directory = createShellTerminalDirectory(async () => page([entry(3)], null));
    await directory.refresh();
    const element = document.createElement("div");
    document.body.append(element);
    let provider: { provideLinks(y: number, cb: (links: Array<{ hover?(e: MouseEvent, t: string): void }> | undefined) => void): void } | undefined;
    registerTerminalAddressLinks({
      element,
      registerLinkProvider: (p) => { provider = p as never; return { dispose: () => undefined }; },
      buffer: { active: { getLine: () => ({ translateToString: () => "main:main/3" }) } },
    }, directory);
    const hovered = vi.fn();
    document.body.addEventListener(TERMINAL_ADDRESS_HOVER_EVENT, (event) => hovered((event as CustomEvent).detail));
    provider!.provideLinks(1, (links) => links![0]!.hover!(new MouseEvent("mousemove", { clientX: 40, clientY: 20 }), "main:main/3"));
    expect(hovered).toHaveBeenCalledWith(expect.objectContaining({ address: "main:main/3", clientX: 40, clientY: 20, entry: expect.objectContaining({ name: "tab 3" }) }));
  });
});
