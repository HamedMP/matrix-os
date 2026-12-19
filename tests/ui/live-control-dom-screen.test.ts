// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveControlClientReadingSchema } from "../../packages/contracts/src/live-control.js";
import { createDomScreen } from "../../packages/ui/src/live-control/dom-screen.js";

// Outcome: Live Control can read and operate Matrix's own windows (open Chat,
// write a message), sees names and states but never what a field holds, and
// cannot reach a terminal, a secret field or its own bar.
afterEach(() => { document.body.innerHTML = ""; });

function desktop(html: string) {
  document.body.innerHTML = html;
  // jsdom lays nothing out, so every control counts as on screen here.
  return createDomScreen({ document, windowSelector: "[data-window-id]", isVisible: () => true });
}
async function read(screen: ReturnType<typeof desktop>) {
  const result = await screen.observe();
  if (!result.ok) throw new Error(result.code);
  // Every reading must be one the gateway contract accepts.
  return LiveControlClientReadingSchema.parse(result.reading);
}
const CHAT = `
  <nav><button aria-label="Open Files">F</button><a href="/x">Docs</a></nav>
  <div data-window-id="w1"><h2>Chat</h2><p>What should we build today?</p>
    <textarea aria-label="Message" placeholder="Ask anything"></textarea><button>Send message</button>
    <label><input type="checkbox" checked> Use tools</label><button disabled>Attach</button></div>`;

describe("the Matrix desktop as a screen", () => {
  it("lists the controls the owner can see by role, name and state, with the open window's text", async () => {
    const reading = await read(desktop(CHAT));
    expect(reading.title).toBe("Matrix desktop");
    expect(reading.elements).toEqual([
      { index: 0, role: "button", name: "Open Files" }, { index: 1, role: "link", name: "Docs" },
      { index: 2, role: "textbox", name: "Message" }, { index: 3, role: "button", name: "Send message" },
      { index: 4, role: "checkbox", name: "Use tools", state: "checked" }, { index: 5, role: "button", name: "Attach", state: "disabled" },
    ]);
    expect(reading.text).toContain("What should we build today?");
  });

  it("never reads what a field contains", async () => {
    const screen = desktop(`<div data-window-id="w1"><textarea aria-label="Note">my private draft</textarea><input placeholder="Search" value="secret query"></div>`);
    const reading = await read(screen);
    expect(reading.elements.map((element) => element.name)).toEqual(["Note", "Search"]);
    expect(JSON.stringify(reading.elements)).not.toMatch(/private draft|secret query/);
  });

  it("leaves out terminals, its own bar, anything a host marked off, and what is not on screen", async () => {
    document.body.innerHTML = `
      <div class="xterm"><textarea aria-label="Terminal input"></textarea></div>
      <div class="mlc-root"><input aria-label="Tell Matrix what to do"><button>Send</button></div>
      <div data-live-control="off"><button>Wipe disk</button></div>
      <button id="hidden">Behind another window</button><button>Visible</button>`;
    const screen = createDomScreen({ document, isVisible: (element) => element.id !== "hidden" });
    expect((await read(screen)).elements).toEqual([{ index: 0, role: "button", name: "Visible" }]);
  });

  it("writes into a field the way typing does and clicks the control it was given", async () => {
    const screen = desktop(CHAT);
    const typed = vi.fn(), clicked = vi.fn();
    document.querySelector("textarea")!.addEventListener("input", (event) => typed((event.target as HTMLTextAreaElement).value));
    document.querySelectorAll("button")[1]!.addEventListener("click", clicked);
    let reading = await read(screen);
    expect(await screen.execute({ readingId: reading.id, command: { kind: "type", element: 2, text: "Analyze the whole project" }, element: reading.elements[2] })).toEqual({ ok: true });
    expect(typed).toHaveBeenLastCalledWith("Analyze the whole project");
    reading = await read(screen);
    expect(await screen.execute({ readingId: reading.id, command: { kind: "click", element: 3 }, element: reading.elements[3] })).toEqual({ ok: true });
    expect(clicked).toHaveBeenCalledOnce();
  });

  it("presses a key where the owner's cursor is, and types there when no field is named", async () => {
    const screen = desktop(CHAT);
    const field = document.querySelector("textarea")!;
    const keys: string[] = [];
    field.addEventListener("keydown", (event) => keys.push(`${event.metaKey ? "meta+" : ""}${event.key}`));
    field.focus();
    let reading = await read(screen);
    await screen.execute({ readingId: reading.id, command: { kind: "type", text: "hi" } });
    expect(field.value).toBe("hi");
    reading = await read(screen);
    await screen.execute({ readingId: reading.id, command: { kind: "press", keys: ["enter"] } });
    reading = await read(screen);
    await screen.execute({ readingId: reading.id, command: { kind: "press", keys: ["meta", "k"] } });
    expect(keys).toEqual(["Enter", "meta+k"]);
  });

  it("names the buttons beside the cursor, so Enter in a message box can be judged as a send", async () => {
    const screen = desktop(`<div><button>Delete account</button></div>
      <div data-window-id="w1"><div><textarea aria-label="Message chat"></textarea><button aria-label="Attach files"></button><button aria-label="Send message"></button></div></div>`);
    expect((await read(screen)).near).toEqual([]);
    document.querySelector("textarea")!.focus();
    // The Delete button elsewhere on the desktop is not what Enter would trigger here.
    expect((await read(screen)).near).toEqual(["Attach files", "Send message"]);
  });

  it("refuses a reading that was already used, a control that is gone, and a secret field", async () => {
    const screen = desktop(`<input aria-label="Name"><input type="password" aria-label="Password"><button>Go</button>`);
    let reading = await read(screen);
    expect(reading.elements[1]).toEqual({ index: 1, role: "textbox", name: "Password", secure: true });
    await screen.execute({ readingId: reading.id, command: { kind: "click", element: 2 }, element: reading.elements[2] });
    expect(await screen.execute({ readingId: reading.id, command: { kind: "click", element: 2 }, element: reading.elements[2] })).toEqual({ ok: false, code: "screen_changed" });
    reading = await read(screen);
    document.querySelector("button")!.remove();
    expect(await screen.execute({ readingId: reading.id, command: { kind: "click", element: 2 }, element: reading.elements[2] })).toEqual({ ok: false, code: "screen_changed" });
    (document.querySelector('input[type="password"]') as HTMLInputElement).focus();
    reading = await read(screen);
    expect(await screen.execute({ readingId: reading.id, command: { kind: "type", text: "hunter2" } })).toEqual({ ok: false, code: "refused" });
    expect((document.querySelector('input[type="password"]') as HTMLInputElement).value).toBe("");
  });

  it("does not type into a terminal that has the cursor, and has no way to open an address", async () => {
    document.body.innerHTML = `<div class="xterm"><textarea aria-label="Terminal input"></textarea></div><button>Other</button>`;
    const screen = createDomScreen({ document, isVisible: () => true });
    const terminal = document.querySelector("textarea")!;
    terminal.focus();
    let reading = await read(screen);
    expect(await screen.execute({ readingId: reading.id, command: { kind: "type", text: "rm -rf ~" } })).toEqual({ ok: false, code: "unsupported" });
    expect(terminal.value).toBe("");
    reading = await read(screen);
    expect(await screen.execute({ readingId: reading.id, command: { kind: "open", target: "https://example.com" } })).toEqual({ ok: false, code: "unsupported" });
  });
});
