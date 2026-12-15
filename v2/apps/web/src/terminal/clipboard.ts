import { toast } from "@mos/ui/lib/toast";
import type { Terminal } from "@xterm/xterm";

const maxText = 256 * 1024;
const selectionKey = "mos.terminal-copy-selection";

export const clipboardText = (data: string) => {
  if (data.length > 350_000 || !/^(?:c|p|);[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
  try {
    const bytes = atob(data.slice(data.indexOf(";") + 1));
    if (bytes.length > maxText || bytes.includes("\0")) return;
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
  } catch (error) {
    if (!(error instanceof DOMException || error instanceof TypeError)) throw error;
    return;
  }
};

export const terminalClipboard = (term: Terminal, computer: () => string | null, copy: (text: string) => void) => {
  const element = term.element;
  if (!element) throw new Error("Open the terminal before connecting the clipboard");
  const forwardingKey = () => "mos.terminal-osc52." + computer();
  const focused = () => document.hasFocus() && element.contains(document.activeElement);
  const osc = term.parser.registerOscHandler(52, (data) => {
    if (!focused() || !computer() || localStorage.getItem(forwardingKey()) !== "on") return true;
    const text = clipboardText(data);
    if (text) copy(text);
    return true;
  });
  const toggle = (event: KeyboardEvent) => {
    if (!event.metaKey || !event.shiftKey || event.ctrlKey || event.code !== "KeyC" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || !computer()) return;
    const key = event.altKey ? forwardingKey() : selectionKey;
    const enabled = event.altKey ? localStorage.getItem(key) !== "on" : localStorage.getItem(key) === "off";
    localStorage.setItem(key, enabled ? "on" : "off");
    const option = event.altKey ? "Clipboard writes from this computer" : "Copy on select";
    toast({ title: option + (enabled ? " enabled" : " disabled"), tone: "info" });
  };
  let selecting = false;
  const down = (event: MouseEvent) => {
    selecting = event.button === 0 && !event.metaKey;
  };
  const up = () => {
    if (!selecting) return;
    selecting = false;
    if (!focused() || localStorage.getItem(selectionKey) === "off" || !term.hasSelection()) return;
    const text = term.getSelection();
    if (text.length > maxText)
      toast({ title: "Selection too long for automatic copy", body: "Press ⌘C to copy it.", tone: "info" });
    else if (text) copy(text);
  };
  element.addEventListener("keydown", toggle, true);
  element.addEventListener("mousedown", down, true);
  document.addEventListener("mouseup", up);
  return () => {
    osc.dispose();
    element.removeEventListener("keydown", toggle, true);
    element.removeEventListener("mousedown", down, true);
    document.removeEventListener("mouseup", up);
  };
};
