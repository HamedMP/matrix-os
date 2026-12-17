import { LIVE_CONTROL_LIMITS, type LiveControlClientReading, type LiveControlCommand, type LiveControlElement } from "@matrix-os/contracts/live-control";
import type { LiveControlClientScreen, LiveControlScreenFailure } from "./use-live-control.js";

const CONTROLS = [
  "a[href]", "button", "input", "textarea", "select", "summary", '[contenteditable=""]', '[contenteditable="true"]',
  ...["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "checkbox", "radio", "switch", "textbox", "combobox", "searchbox", "treeitem"].map((role) => `[role="${role}"]`),
].join(", ");
/**
 * Never read and never driven: Live Control's own bar, and terminals, where
 * typed text runs as commands on the owner's computer. A host can mark more
 * with `data-live-control="off"`.
 */
const OFF_LIMITS = '.mlc-root, .xterm, [data-live-control="off"]';
const SECRET_AUTOCOMPLETE = /\b(?:one-time-code|current-password|new-password|cc-number|cc-csc|cc-exp)\b/;
const SCROLL_STEP_PX = 120;
const KEY_NAMES: Record<string, string> = {
  enter: "Enter", tab: "Tab", escape: "Escape", backspace: "Backspace", delete: "Delete", space: " ",
  arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight",
  home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
};

/** What is at the middle of the window, where a document can say. */
function atCentre(document: Document): Element | null {
  const view = document.defaultView;
  return view && typeof document.elementFromPoint === "function" ? document.elementFromPoint(view.innerWidth / 2, view.innerHeight / 2) : null;
}

type Failure = { ok: false; code: LiveControlScreenFailure };
const fail = (code: LiveControlScreenFailure): Failure => ({ ok: false, code });
const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
const isField = (element: Element): element is HTMLInputElement | HTMLTextAreaElement => element.tagName === "INPUT" || element.tagName === "TEXTAREA";
const isEditable = (element: Element) => element.tagName === "TEXTAREA" || (element as HTMLElement).isContentEditable === true
  || ["", "true"].includes(element.getAttribute("contenteditable") ?? "no")
  || (element.tagName === "INPUT" && !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"].includes((element as HTMLInputElement).type));

function roleOf(element: Element): string {
  const explicit = squash(element.getAttribute("role")).toLowerCase();
  if (explicit) return explicit.slice(0, 40);
  switch (element.tagName) {
    case "A": return "link";
    case "BUTTON": case "SUMMARY": return "button";
    case "SELECT": return "combobox";
    case "INPUT": {
      const type = (element as HTMLInputElement).type;
      if (type === "checkbox" || type === "radio") return type;
      if (type === "search") return "searchbox";
      if (type === "range") return "slider";
      return ["button", "submit", "reset", "image"].includes(type) ? "button" : "textbox";
    }
    default: return "textbox";
  }
}

function nameOf(element: Element): string {
  const document = element.ownerDocument;
  const labelled = squash(element.getAttribute("aria-labelledby")).split(" ").filter(Boolean)
    .map((id) => squash(document.getElementById(id)?.textContent)).filter(Boolean).join(" ");
  const field = isField(element) || element.tagName === "SELECT" ? element as HTMLInputElement : undefined;
  const name = squash(element.getAttribute("aria-label")) || labelled
    || (field ? squash(field.labels?.[0]?.textContent) || squash(field.getAttribute("placeholder")) : "")
    // A field's text is what the owner typed, not its name, so it is never read.
    || (isEditable(element) || field ? "" : squash(element.textContent))
    || squash(element.getAttribute("title")) || squash(element.querySelector("img[alt]")?.getAttribute("alt"))
    || (isEditable(element) ? "Text field" : "");
  return name.slice(0, LIVE_CONTROL_LIMITS.labelMax);
}

function stateOf(element: Element, role: string): LiveControlElement["state"] {
  const disabled = (element as HTMLButtonElement).disabled === true || element.getAttribute("aria-disabled") === "true";
  const ticks = ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role);
  const checked = ticks ? ((element as HTMLInputElement).checked === true || element.getAttribute("aria-checked") === "true" ? "checked" : "unchecked") : undefined;
  return (checked ? (disabled ? `${checked} disabled` : checked) : disabled ? "disabled" : undefined) as LiveControlElement["state"];
}

const isSecret = (element: Element) => element.tagName === "INPUT"
  && ((element as HTMLInputElement).type === "password" || SECRET_AUTOCOMPLETE.test(element.getAttribute("autocomplete") ?? ""));

/** Whether the owner can see this control: laid out, inside the window, and not under another window. */
function seen(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  const box = element.getBoundingClientRect();
  if (!view || box.width < 1 || box.height < 1) return false;
  if (box.bottom <= 0 || box.right <= 0 || box.top >= view.innerHeight || box.left >= view.innerWidth) return false;
  const check = (element as Element & { checkVisibility?(options: object): boolean }).checkVisibility;
  if (typeof check === "function" && !check.call(element, { visibilityProperty: true, opacityProperty: true })) return false;
  const x = Math.min(view.innerWidth - 1, Math.max(0, box.left + box.width / 2));
  const y = Math.min(view.innerHeight - 1, Math.max(0, box.top + box.height / 2));
  const top = element.ownerDocument.elementFromPoint(x, y);
  return !top || element.contains(top) || top.contains(element);
}

/** Sets a field's text the way typing does, so the app's own change handlers run. */
function enterText(element: Element, text: string, replace: boolean): boolean {
  const document = element.ownerDocument;
  (element as HTMLElement).focus();
  if (isField(element)) {
    if (replace) element.select?.();
    // The browser's own text insertion fires the events an app listens for. Where it is missing, set the value the same way.
    if (typeof document.execCommand === "function" && document.execCommand("insertText", false, text)) return true;
    const prototype = element.tagName === "TEXTAREA" ? element.ownerDocument.defaultView?.HTMLTextAreaElement.prototype : element.ownerDocument.defaultView?.HTMLInputElement.prototype;
    const setValue = prototype ? Object.getOwnPropertyDescriptor(prototype, "value")?.set : undefined;
    if (!setValue) return false;
    setValue.call(element, replace ? text : `${element.value}${text}`);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  if (replace) document.getSelection()?.selectAllChildren(element);
  return typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
}

function click(element: Element) {
  const view = element.ownerDocument.defaultView;
  const box = element.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, composed: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, button: 0 };
  // Menus and window chrome often open on pointer-down rather than on click.
  if (view && typeof view.PointerEvent === "function") {
    element.dispatchEvent(new view.PointerEvent("pointerdown", { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    element.dispatchEvent(new view.MouseEvent("mousedown", at));
    element.dispatchEvent(new view.PointerEvent("pointerup", { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    element.dispatchEvent(new view.MouseEvent("mouseup", at));
  }
  (element as HTMLElement).focus?.();
  (element as HTMLElement).click();
}

function scrollable(start: Element | null): Element | null {
  for (let node = start; node; node = node.parentElement) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (style && /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
  }
  return null;
}

/**
 * The buttons that share the smallest container with the cursor: a message box
 * and its Send button, say. The gateway uses their names to decide whether
 * pressing Enter there needs the owner's yes.
 */
function buttonsNear(focused: Element | null, allowed: (element: Element | null) => element is Element): string[] {
  if (!allowed(focused) || !isEditable(focused)) return [];
  for (let scope = focused.parentElement; scope && scope !== focused.ownerDocument.body; scope = scope.parentElement) {
    const names = [...scope.querySelectorAll('button, [role="button"], input[type="submit"]')].filter((button) => allowed(button)).map(nameOf).filter(Boolean);
    if (names.length) return names.slice(0, 12);
  }
  return [];
}

export interface DomScreenOptions {
  document: Document;
  /** Marks one app window, so the visible text read is the window the owner is in. */
  windowSelector?: string;
  /** Replaces the layout test, for a document that has no layout. */
  isVisible?(element: Element): boolean;
}

/**
 * The Matrix desktop this client is showing, as a screen Live Control can read
 * and operate: its app windows, dock and menus, through the page's own
 * controls. It reads names and states, never what a field contains, and it
 * stays out of terminals and out of Live Control's own bar. Pages inside app
 * frames are not reachable from here and are not listed.
 */
export function createDomScreen(options: DomScreenOptions): LiveControlClientScreen {
  const { document } = options;
  const visible = options.isVisible ?? seen;
  let latest: { id: string; elements: Element[] } | undefined;
  let readings = 0;
  const allowed = (element: Element | null): element is Element => Boolean(element) && !element!.closest(OFF_LIMITS);

  function focusedWindow(): Element | null {
    if (!options.windowSelector) return null;
    const focused = document.activeElement?.closest(options.windowSelector);
    if (focused && allowed(focused)) return focused;
    return atCentre(document)?.closest(options.windowSelector) ?? document.querySelector(options.windowSelector);
  }

  return {
    label: "Matrix",
    async observe() {
      const found: Element[] = [];
      const elements: LiveControlClientReading["elements"] = [];
      for (const element of document.querySelectorAll(CONTROLS)) {
        if (elements.length >= LIVE_CONTROL_LIMITS.elementsMax) break;
        if (!allowed(element) || element.getAttribute("aria-hidden") === "true" || (element as HTMLInputElement).type === "hidden" || (element as HTMLInputElement).type === "file") continue;
        if (!visible(element)) continue;
        const name = nameOf(element);
        if (!name) continue;
        const role = roleOf(element);
        const state = stateOf(element, role);
        elements.push({ index: elements.length, role, name, ...(state ? { state } : {}), ...(isSecret(element) ? { secure: true as const } : {}) });
        found.push(element);
      }
      const near = buttonsNear(document.activeElement, allowed);
      const region = focusedWindow();
      const text = region ? squash((region as HTMLElement).innerText ?? region.textContent).slice(0, LIVE_CONTROL_LIMITS.screenTextMax) : "";
      const id = `dom_${++readings}_${Math.random().toString(36).slice(2, 10)}`;
      latest = { id, elements: found };
      return { ok: true, reading: { id, title: "Matrix desktop", ...(text ? { text } : {}), near, elements } };
    },
    async execute({ readingId, command, element: wanted }: { readingId: string; command: LiveControlCommand; element?: LiveControlElement }) {
      const reading = latest;
      if (!reading || reading.id !== readingId) return fail("screen_changed");
      latest = undefined;
      const target = wanted ? reading.elements[wanted.index] : undefined;
      if (wanted && (!target || !target.isConnected || !allowed(target))) return fail("screen_changed");
      const focused = allowed(document.activeElement) ? document.activeElement : null;
      switch (command.kind) {
        case "click":
          if (!target) return fail("screen_changed");
          click(target);
          return { ok: true };
        case "type": {
          const field = target ?? focused;
          if (!field || !isEditable(field)) return fail("unsupported");
          if (isSecret(field)) return fail("refused");
          return enterText(field, command.text, Boolean(target)) ? { ok: true } : fail("unsupported");
        }
        case "select": {
          if (!target || target.tagName !== "SELECT") return fail("unsupported");
          const select = target as HTMLSelectElement;
          const wantedOption = command.option.trim().toLowerCase();
          const option = [...select.options].find((candidate) => squash(candidate.textContent).toLowerCase() === wantedOption || candidate.value.toLowerCase() === wantedOption);
          if (!option) return fail("unsupported");
          select.value = option.value;
          select.dispatchEvent(new Event("input", { bubbles: true }));
          select.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true };
        }
        case "press": {
          const key = command.keys[command.keys.length - 1]!;
          const modifiers = new Set(command.keys.slice(0, -1));
          const on = focused ?? document.body;
          const init = { key: KEY_NAMES[key] ?? key, bubbles: true, cancelable: true, composed: true,
            ctrlKey: modifiers.has("ctrl"), altKey: modifiers.has("alt"), shiftKey: modifiers.has("shift"), metaKey: modifiers.has("meta") };
          const proceed = on.dispatchEvent(new KeyboardEvent("keydown", init));
          on.dispatchEvent(new KeyboardEvent("keyup", init));
          // A made-up key press does not submit a form by itself, so do what Enter would have done.
          if (proceed && key === "enter" && modifiers.size === 0 && on.tagName === "INPUT") (on as HTMLInputElement).form?.requestSubmit();
          return { ok: true };
        }
        case "scroll": {
          const start = focused ?? atCentre(document);
          const area = scrollable(allowed(start) ? start : null);
          if (!area) return fail("unsupported");
          area.scrollBy({ top: (command.direction === "down" ? 1 : -1) * command.steps * SCROLL_STEP_PX });
          return { ok: true };
        }
        default:
          return fail("unsupported");
      }
    },
  };
}
