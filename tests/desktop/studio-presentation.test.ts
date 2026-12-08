// @vitest-environment jsdom
// Native app theme transport (Studio v2 D41): the shared validator, the pure
// root applier and the preload receiver that turns a host presentation into
// the Web `os:theme-update` contract.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMBED_PRESENTATION_INVOKE,
  STUDIO_PRESENTATION_EVENT,
  applyStudioPresentation,
  createStudioPresentationReceiver,
  sanitizeStudioPresentation,
  studioPresentationMessage,
  type StudioPresentation,
} from "../../desktop/src/shared/studio-presentation";
import { INVOKE_CHANNELS } from "../../desktop/src/shared/ipc-contract";

const DARK: StudioPresentation = {
  studio: { theme: "dark" },
  variables: { "--matrix-bg": "#0c0c0c", "--matrix-fg": "#f0f0f0", "--matrix-color-scheme": "dark" },
};

afterEach(() => {
  const root = document.documentElement;
  root.removeAttribute("style");
  root.removeAttribute("data-studio-v2");
  root.removeAttribute("data-studio-theme");
  vi.restoreAllMocks();
});

describe("sanitizeStudioPresentation", () => {
  it("accepts a bounded Matrix palette with a light or dark Studio mode or no Studio", () => {
    expect(sanitizeStudioPresentation(DARK)).toEqual(DARK);
    expect(sanitizeStudioPresentation({ ...DARK, studio: { theme: "light" } })?.studio).toEqual({ theme: "light" });
    expect(sanitizeStudioPresentation({ ...DARK, studio: null })?.studio).toBeNull();
    expect(sanitizeStudioPresentation({
      studio: null,
      variables: { "--matrix-font-sans": "\"Inter\", system-ui, sans-serif", "--matrix-ring": "color-mix(in srgb, #fff 33%, transparent)" },
    })).not.toBeNull();
  });

  it.each([
    ["an unknown Studio theme", { ...DARK, studio: { theme: "sepia" } }],
    ["a missing studio field", { variables: DARK.variables }],
    ["an extra field", { ...DARK, html: "<b>" }],
    ["a non-Matrix variable", { studio: null, variables: { "--background": "#000" } }],
    ["an uppercase variable", { studio: null, variables: { "--matrix-BG": "#000" } }],
    ["a long variable name", { studio: null, variables: { [`--matrix-${"a".repeat(49)}`]: "#000" } }],
    ["a declaration break", { studio: null, variables: { "--matrix-bg": "#000; background: red" } }],
    ["a rule break", { studio: null, variables: { "--matrix-bg": "red } body { color: red" } }],
    ["markup", { studio: null, variables: { "--matrix-bg": "<script>" } }],
    ["a CSS escape", { studio: null, variables: { "--matrix-bg": "\\75rl(x)" } }],
    ["a url()", { studio: null, variables: { "--matrix-bg": "url(https://tracker.test/x)" } }],
    ["an uppercase URL()", { studio: null, variables: { "--matrix-bg": "URL( https://tracker.test/x)" } }],
    ["an image-set()", { studio: null, variables: { "--matrix-bg": "image-set(\"https://tracker.test/x\" 1x)" } }],
    ["an expression()", { studio: null, variables: { "--matrix-bg": "expression(alert(1))" } }],
    ["an oversize value", { studio: null, variables: { "--matrix-bg": "a".repeat(201) } }],
    ["an empty value", { studio: null, variables: { "--matrix-bg": "" } }],
    ["a non-string value", { studio: null, variables: { "--matrix-bg": 12 } }],
    ["too many variables", { studio: null, variables: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`--matrix-v${i}`, "#000"])) }],
  ])("rejects %s", (_label, payload) => {
    expect(sanitizeStudioPresentation(payload)).toBeNull();
  });

  it("registers the renderer invoke channel through the shared contract", () => {
    expect(INVOKE_CHANNELS["embed:set-presentation"]).toBe(EMBED_PRESENTATION_INVOKE["embed:set-presentation"]);
    const request = INVOKE_CHANNELS["embed:set-presentation"].request;
    expect(request.safeParse({ embedId: "embed-1", presentation: DARK }).success).toBe(true);
    expect(request.safeParse({ embedId: "", presentation: DARK }).success).toBe(false);
    expect(request.safeParse({ embedId: "embed-1", presentation: { ...DARK, studio: { theme: "dim" } } }).success).toBe(false);
  });
});

describe("applyStudioPresentation", () => {
  it("sets the Matrix variables and Studio markers on the document root", () => {
    const root = document.documentElement;
    applyStudioPresentation(root, DARK);
    expect(root.style.getPropertyValue("--matrix-bg")).toBe("#0c0c0c");
    expect(root.style.getPropertyValue("--matrix-color-scheme")).toBe("dark");
    expect(root.getAttribute("data-studio-v2")).toBe("");
    expect(root.getAttribute("data-studio-theme")).toBe("dark");
  });

  it("removes the Studio markers and stale host variables on an ordinary surface", () => {
    const root = document.documentElement;
    const owned = applyStudioPresentation(root, DARK);
    root.style.setProperty("--matrix-app-own", "keep");
    applyStudioPresentation(root, { studio: null, variables: { "--matrix-bg": "#ffffff" } }, owned);
    expect(root.hasAttribute("data-studio-v2")).toBe(false);
    expect(root.hasAttribute("data-studio-theme")).toBe(false);
    expect(root.style.getPropertyValue("--matrix-bg")).toBe("#ffffff");
    expect(root.style.getPropertyValue("--matrix-fg")).toBe("");
    expect(root.style.getPropertyValue("--matrix-app-own")).toBe("keep");
  });
});

describe("createStudioPresentationReceiver", () => {
  it("applies a host presentation and posts the Web theme-update contract to the page origin", () => {
    const postMessage = vi.spyOn(window, "postMessage");
    const receive = createStudioPresentationReceiver(window);
    receive({}, DARK);
    expect(document.documentElement.getAttribute("data-studio-theme")).toBe("dark");
    expect(postMessage).toHaveBeenCalledWith(
      { type: "os:theme-update", payload: DARK.variables, studio: { theme: "dark" } },
      window.location.origin,
    );
    receive({}, { ...DARK, studio: null });
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "os:theme-update", payload: DARK.variables, studio: null },
      window.location.origin,
    );
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(false);
  });

  it("re-validates in the preload and drops a hostile payload without touching the page", () => {
    const postMessage = vi.spyOn(window, "postMessage");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const receive = createStudioPresentationReceiver(window);
    receive({}, { studio: { theme: "dark" }, variables: { "--matrix-bg": "url(https://tracker.test)" } });
    expect(postMessage).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(false);
  });

  it("buffers the latest presentation until the document root exists", () => {
    const listeners: Array<() => void> = [];
    const root = document.createElement("html");
    const fakeDocument = {
      documentElement: null as HTMLElement | null,
      addEventListener: vi.fn((_type: string, listener: () => void) => { listeners.push(listener); }),
      removeEventListener: vi.fn(),
    };
    const fakeWindow = { document: fakeDocument, postMessage: vi.fn(), location: { origin: "https://gateway.test" } };
    const receive = createStudioPresentationReceiver(fakeWindow);
    receive({}, { ...DARK, studio: { theme: "light" } });
    receive({}, DARK);
    expect(fakeWindow.postMessage).not.toHaveBeenCalled();
    fakeDocument.documentElement = root;
    for (const listener of listeners) listener();
    expect(root.getAttribute("data-studio-theme")).toBe("dark");
    expect(fakeWindow.postMessage).toHaveBeenCalledOnce();
    expect(fakeWindow.postMessage).toHaveBeenCalledWith(studioPresentationMessage(DARK), "https://gateway.test");
  });

  it("uses one host-to-app event channel", () => {
    expect(STUDIO_PRESENTATION_EVENT).toBe("embed:studio-presentation");
  });
});
