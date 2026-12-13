// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppViewer } from "@/components/AppViewer";
import { APP_IFRAME_SANDBOX, appDocumentSource } from "@/components/app-viewer-helpers";
import { usePreviewWindow } from "@/hooks/usePreviewWindow";
import { useWindowManager } from "@/hooks/useWindowManager";
import { OWNER_PAGE_HEADER } from "../../packages/gateway/src/store/served-content.js";

/** The file watcher the viewer registers, so a test can say the page changed on disk. */
let fileChanged: ((path: string, event: string) => void) | null = null;
vi.mock("@/hooks/useFileWatcher", () => ({ useFileWatcher: (listener: (path: string, event: string) => void) => { fileChanged = listener; } }));
vi.mock("@/lib/collaboration-organization-state", () => ({ useCollaborationOrganization: () => ({ status: "none" }) }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ send: vi.fn(), subscribe: () => () => undefined }) }));
vi.mock("@/lib/app-session", () => ({ openAppSession: vi.fn(async () => undefined) }));
vi.mock("@/components/file-browser/ShellFileAuthority", () => ({ ShellFileAuthority: ({ children }: { children: (identity: string, gatewayUrl: string) => React.ReactNode }) => children("owner-files", "") }));
vi.mock("@/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn() }));

/**
 * Outcome (Web Desktop, Web Canvas, Web Mobile): a legacy file app (apps/todo.html, a page the
 * owner wrote) opens in its app window and gets the MatrixOS bridge, and nothing else is ever run
 * from an owner-file URL.
 * Fault (ENG-764 Codex r8 P1-1): the viewer pointed its frame at /files/<page>, so the gateway had
 * to answer frame loads with runnable HTML, for any frame. The viewer now reads the page's inert
 * text and runs it in its sandboxed srcdoc frame, only when the gateway says it is the owner's page.
 */
const PAGE = "<!doctype html><html><head><title>Todo</title></head><body><script>window.ran = true</script></body></html>";
/** What GET /files/<page> answers: inert text, marked or not as the owner's own page. */
let answer: (url: string) => Response;
const requests: string[] = [];
const inert = (text: string, ownerPage: boolean) => new Response(text, {
  headers: { "content-type": "text/plain; charset=utf-8", "content-security-policy": "sandbox; default-src 'none'", ...(ownerPage ? { [OWNER_PAGE_HEADER]: "1" } : {}) },
});

beforeEach(() => {
  requests.length = 0;
  answer = () => inert(PAGE, true);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    if (url.includes("/api/collaboration/")) return Response.json(null);
    return answer(url);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const frame = (container: HTMLElement) => container.querySelector("iframe")!;

describe("AppViewer legacy file apps", () => {
  it("runs the owner's page from its text in the sandboxed srcdoc frame, with the bridge, and never navigates the frame to /files/", async () => {
    const { container } = render(<AppViewer path="apps/todo.html" />);
    await waitFor(() => expect(frame(container).getAttribute("srcdoc")).toBeTruthy());
    const iframe = frame(container);
    expect(requests.filter(url => url.includes("/files/"))).toEqual([`${window.location.origin}/files/apps/todo.html`]);
    expect(iframe.getAttribute("src")).toBe("about:blank");
    expect(iframe.getAttribute("sandbox")).toBe(APP_IFRAME_SANDBOX);
    const srcdoc = iframe.getAttribute("srcdoc")!;
    expect(srcdoc).toContain("window.ran = true");
    expect(srcdoc).toContain("window.MatrixOS");
    // Relative links in the page resolve next to it.
    expect(srcdoc).toContain(`<base href="${window.location.origin}/files/apps/">`);
  });

  // Outcome: a legacy page still gets the script and the stylesheet it links.
  // Fault (ENG-764 Codex r9 P2-1): the srcdoc path marked every linked script and stylesheet
  // crossorigin="use-credentials", as it does for runtime apps. That turns the load into a CORS
  // request from the frame's null origin, and /files/ gives no credentialed CORS answer in
  // production (access-middleware.ts: only the local-development bypass allows origin "null"), so
  // the browser dropped both and the page opened bare.
  it("keeps the page's linked script and stylesheet as ordinary loads, next to the page", async () => {
    const linked = '<!doctype html><html><head><title>Todo</title><link rel="stylesheet" href="todo.css"><script src="todo.js"></script><script defer src="lib/store.js"></script></head><body><ul id="list"></ul></body></html>';
    answer = () => inert(linked, true);
    const { container } = render(<AppViewer path="projects/todo/index.html" />);
    await waitFor(() => expect(frame(container).getAttribute("srcdoc")).toBeTruthy());
    const page = new DOMParser().parseFromString(frame(container).getAttribute("srcdoc")!, "text/html");
    expect(page.querySelector("base")?.getAttribute("href")).toBe(`${window.location.origin}/files/projects/todo/`);
    const assets = [...page.querySelectorAll("script[src], link[rel=stylesheet]")].map(node => ({
      url: node.getAttribute("src") ?? node.getAttribute("href"), crossorigin: node.getAttribute("crossorigin"),
    }));
    expect(assets).toEqual([
      { url: "todo.css", crossorigin: null },
      { url: "todo.js", crossorigin: null },
      { url: "lib/store.js", crossorigin: null },
    ]);
    // The bridge is still there, ahead of the page's own scripts.
    expect(frame(container).getAttribute("srcdoc")).toContain("window.MatrixOS");
  });

  it("a runtime app's assets keep their credentialed loads (its /apps/ route answers them)", async () => {
    answer = () => new Response('<!doctype html><html><head><script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css"></head><body></body></html>', { headers: { "content-type": "text/html" } });
    const { container } = render(<AppViewer path="apps/notes" />);
    await waitFor(() => expect(frame(container).getAttribute("srcdoc")).toBeTruthy());
    const page = new DOMParser().parseFromString(frame(container).getAttribute("srcdoc")!, "text/html");
    const appUrl = `${window.location.origin}/apps/notes/`;
    expect(requests.filter(url => new URL(url, window.location.origin).pathname.startsWith("/apps/"))).toEqual([appUrl]);
    expect(page.querySelector("base")?.getAttribute("href")).toBe(appUrl);
    expect([...page.querySelectorAll("script[src], link[rel=stylesheet]")].map(node => node.getAttribute("crossorigin"))).toEqual(["use-credentials", "use-credentials"]);
  });

  it("does not run a page the gateway does not mark as the owner's own (Matrix Store code), or one it refuses", async () => {
    for (const refused of [() => inert(PAGE, false), () => new Response("Removed from the Matrix Store for safety.", { status: 403 })]) {
      answer = refused;
      requests.length = 0;
      const { container, unmount } = render(<AppViewer path="apps/garden/nested/page.html" />);
      await waitFor(() => expect(requests.some(url => url.endsWith("/files/apps/garden/nested/page.html"))).toBe(true));
      await new Promise(resolve => setTimeout(resolve, 20));
      // Nothing runs: no frame at all (the unmarked page gets its own message), or a blank one.
      const iframe = container.querySelector("iframe");
      expect(iframe?.getAttribute("srcdoc") ?? null).toBeNull();
      expect(iframe?.getAttribute("src") ?? "about:blank").toBe("about:blank");
      unmount();
    }
  });

  // Codex r10 P2-4. Fault: a refusal stuck to the path, so the page stayed blocked after it changed
  // on disk into one the gateway marks as the owner's.
  it("runs the page once a reload after a change on disk says it is the owner's", async () => {
    answer = () => inert(PAGE, false);
    const { container } = render(<AppViewer path="apps/todo.html" />);
    expect(await screen.findByText("This page can't run as an app.")).toBeTruthy();
    answer = () => inert(PAGE, true);
    act(() => fileChanged?.("apps/todo.html", "change"));
    await waitFor(() => expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("window.ran = true"));
    expect(screen.queryByText("This page can't run as an app.")).toBeNull();
  });

  it("tells the owner an unmarked page can't run as an app and opens it as a file in Preview instead", async () => {
    answer = () => inert(PAGE, false);
    usePreviewWindow.setState({ tabs: [], activeTabId: null });
    const openWindow = vi.fn();
    useWindowManager.setState({ windows: [], openWindow } as never);
    render(<AppViewer path="Downloads/invoice.html" />);
    expect(await screen.findByText("This page can't run as an app.")).toBeTruthy();
    expect(document.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open as file" }));
    expect(usePreviewWindow.getState().tabs).toMatchObject([{ path: "Downloads/invoice.html", authority: "owner-files", mode: "source" }]);
    expect(openWindow).toHaveBeenCalledWith("Preview", "__preview-window__", 0);
  });

  it("keeps a file that is not a page as a plain frame load, where the gateway serves it inert", () => {
    const { container } = render(<AppViewer path="projects/site/logo.svg" />);
    expect(frame(container).getAttribute("src")).toBe("/files/projects/site/logo.svg");
    expect(frame(container).getAttribute("srcdoc")).toBeNull();
    expect(requests.filter(url => url.includes("/files/"))).toEqual([]);
  });

  it("names where each kind of path is loaded from", () => {
    const gateway = "https://app.test/vm/maya";
    expect(appDocumentSource("apps/notes", gateway)).toEqual({ kind: "runtime", url: `${gateway}/apps/notes/`, baseHref: `${gateway}/apps/notes/` });
    expect(appDocumentSource("apps/todo.html", gateway)).toEqual({ kind: "page", url: `${gateway}/files/apps/todo.html`, baseHref: `${gateway}/files/apps/` });
    expect(appDocumentSource("projects/my site/Start Page.html", gateway)).toEqual({
      kind: "page", url: `${gateway}/files/projects/my%20site/Start%20Page.html`, baseHref: `${gateway}/files/projects/my%20site/`,
    });
    expect(appDocumentSource("index.html", gateway)).toEqual({ kind: "page", url: `${gateway}/files/index.html`, baseHref: `${gateway}/files/` });
    expect(appDocumentSource("projects/site/data.json", gateway)).toEqual({ kind: "file", src: "/files/projects/site/data.json" });
  });
});
