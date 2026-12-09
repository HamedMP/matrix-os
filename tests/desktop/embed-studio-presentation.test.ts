// Main-side native app theme transport (Studio v2 D41): the embed service
// remembers the last presentation per app embed, sends it only to views that
// carry the app preload, and re-sends it on every child navigation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmbedService } from "@desktop/main/embeds/embed-service";
import { EmbedPresentationStore, MAX_STORED_PRESENTATIONS } from "@desktop/main/embeds/studio-presentation";
import { MAX_TOTAL_EMBEDS } from "@desktop/main/embeds/embed-manager";
import { STUDIO_PRESENTATION_EVENT, type StudioPresentation } from "@desktop/shared/studio-presentation";
import { resolveAppLaunchUrl } from "@desktop/main/embeds/app-launch";
import { registerIpcHandlers, type HandlerContext } from "@desktop/main/ipc/handlers";

const electronMock = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;
  const contents: Array<{
    handlers: Map<string, Handler[]>;
    send: ReturnType<typeof vi.fn>;
    emit: (event: string) => void;
    destroyed: boolean;
  }> = [];
  let nextId = 1;
  class WebContentsView {
    webContents: Record<string, unknown>;
    setBounds = vi.fn();
    setBorderRadius = vi.fn();
    constructor(public options: unknown) {
      const handlers = new Map<string, Handler[]>();
      const entry = {
        handlers,
        send: vi.fn(),
        destroyed: false,
        emit: (event: string) => { for (const handler of handlers.get(event) ?? []) handler({}); },
      };
      contents.push(entry);
      this.webContents = {
        id: nextId++,
        session: {
          setPermissionCheckHandler: vi.fn(),
          setPermissionRequestHandler: vi.fn(),
          webRequest: { onBeforeSendHeaders: vi.fn() },
        },
        on: vi.fn((event: string, handler: Handler) => {
          handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        }),
        send: entry.send,
        setWindowOpenHandler: vi.fn(),
        loadURL: vi.fn(async () => {}),
        isDestroyed: () => entry.destroyed,
        close: vi.fn(() => { entry.destroyed = true; }),
        getZoomFactor: () => 1,
        setZoomFactor: vi.fn(),
      };
    }
  }
  return {
    contents,
    WebContentsView,
    shell: { openExternal: vi.fn() },
    session: { fromPartition: vi.fn() },
    net: { request: vi.fn() },
  };
});

vi.mock("electron", () => electronMock);
vi.mock("@desktop/main/embeds/app-launch", () => ({
  resolveAppLaunchUrl: vi.fn(async () => ({ ok: true, url: "https://gateway.test/apps/notes/" })),
  fetchAppLaunchToken: vi.fn(),
}));

const BOUNDS = { x: 0, y: 0, width: 800, height: 600 };
const DARK: StudioPresentation = {
  studio: { theme: "dark" },
  variables: { "--matrix-bg": "#0c0c0c", "--matrix-color-scheme": "dark" },
};
const PLAIN: StudioPresentation = { studio: null, variables: { "--matrix-bg": "#ffffff" } };

function makeService() {
  const window = { contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }, isDestroyed: () => false };
  return new EmbedService({
    getWindow: () => window as never,
    getGatewayOrigin: () => "https://gateway.test",
    getToken: () => "synthetic",
    emitState: vi.fn(),
    appBridge: { register: vi.fn(), unregister: vi.fn(), clear: vi.fn(), initialParticipant: vi.fn(async () => null) } as never,
    appPreloadPath: "/preload/index.cjs",
  });
}

beforeEach(() => {
  electronMock.contents.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("EmbedService presentation", () => {
  it("sends the presentation to a bridged app view and re-sends it on every child navigation", async () => {
    const service = makeService();
    const { embedId } = await service.open({ kind: "app", slug: "notes", bounds: BOUNDS });
    const child = electronMock.contents[0]!;

    expect(service.setPresentation(embedId, DARK)).toBe(true);
    expect(child.send).toHaveBeenLastCalledWith(STUDIO_PRESENTATION_EVENT, DARK);

    expect(service.setPresentation(embedId, PLAIN)).toBe(true);
    child.send.mockClear();
    child.emit("dom-ready");
    expect(child.send).toHaveBeenCalledExactlyOnceWith(STUDIO_PRESENTATION_EVENT, PLAIN);
    child.emit("did-navigate");
    expect(child.send).toHaveBeenLastCalledWith(STUDIO_PRESENTATION_EVENT, PLAIN);
  });

  it("does not send before a presentation exists", async () => {
    const service = makeService();
    await service.open({ kind: "app", slug: "notes", bounds: BOUNDS });
    electronMock.contents[0]!.emit("dom-ready");
    expect(electronMock.contents[0]!.send).not.toHaveBeenCalled();
  });

  it("answers ok:false for an unknown embed without throwing", () => {
    expect(makeService().setPresentation("missing-embed", DARK)).toBe(false);
  });

  it("never sends a presentation to a view without the app preload", async () => {
    const service = makeService();
    const { embedId } = await service.open({ kind: "browser", url: "https://example.com/", bounds: BOUNDS });
    const child = electronMock.contents[0]!;
    expect(service.setPresentation(embedId, DARK)).toBe(false);
    child.emit("dom-ready");
    expect(child.send).not.toHaveBeenCalled();
  });

  it("rejects an invalid presentation in main even when the IPC schema was bypassed", async () => {
    const service = makeService();
    const { embedId } = await service.open({ kind: "app", slug: "notes", bounds: BOUNDS });
    const hostile = { studio: null, variables: { "--matrix-bg": "url(https://tracker.test)" } } as StudioPresentation;
    expect(service.setPresentation(embedId, hostile)).toBe(false);
    expect(electronMock.contents[0]!.send).not.toHaveBeenCalled();
  });

  it("forgets the presentation when the embed closes", async () => {
    const service = makeService();
    const { embedId } = await service.open({ kind: "app", slug: "notes", bounds: BOUNDS });
    service.setPresentation(embedId, DARK);
    expect(service.close(embedId)).toBe(true);
    expect(service.setPresentation(embedId, DARK)).toBe(false);
    const internals = service as unknown as { presentations: EmbedPresentationStore };
    expect(internals.presentations.size).toBe(0);
  });

  it("keeps a presentation set while the app waits for sign-in and applies it once the view exists", async () => {
    vi.mocked(resolveAppLaunchUrl).mockResolvedValueOnce({ ok: false, state: "auth-required" });
    const service = makeService();
    const { embedId, state } = await service.open({ kind: "app", slug: "notes", bounds: BOUNDS });
    expect(state).toBe("auth-required");
    expect(service.setPresentation(embedId, DARK)).toBe(true);
    await expect(service.retryAuth(embedId)).resolves.toBe(true);
    const child = electronMock.contents[0]!;
    child.emit("dom-ready");
    expect(child.send).toHaveBeenLastCalledWith(STUDIO_PRESENTATION_EVENT, DARK);
  });
});

describe("embed:set-presentation IPC", () => {
  function registerWith(setPresentation: (embedId: string, presentation: StudioPresentation) => boolean) {
    const listeners = new Map<string, (event: unknown, payload: unknown) => unknown>();
    registerIpcHandlers({ handle: (channel, listener) => { listeners.set(channel, listener); } }, {
      buildSource: null,
      downloadFile: vi.fn(), cancelFileDownload: vi.fn(), uploadOrganizationDrive: vi.fn(),
      downloadOrganizationDrive: vi.fn(), cancelOrganizationDriveTransfer: vi.fn(),
      authorizeSender: () => true, openTerminalWindow: vi.fn(), focusMainWindow: vi.fn(),
      setTitlebarOverlay: vi.fn(), nativeActionsReady: vi.fn(),
      shortcuts: { snapshot: vi.fn(), set: vi.fn(), setRecording: vi.fn(), setTerminalClaims: vi.fn() },
      embeds: { setPresentation },
    } as unknown as HandlerContext);
    return (payload: unknown) => listeners.get("embed:set-presentation")!({}, payload);
  }

  it("routes a validated presentation and answers ok:false for an unknown embed", async () => {
    const setPresentation = vi.fn((embedId: string) => embedId === "embed-1");
    const invoke = registerWith(setPresentation);
    await expect(invoke({ embedId: "embed-1", presentation: DARK })).resolves.toEqual({ ok: true });
    expect(setPresentation).toHaveBeenCalledWith("embed-1", DARK);
    await expect(invoke({ embedId: "missing", presentation: DARK })).resolves.toEqual({ ok: false });
  });

  it("rejects hostile CSS at the IPC boundary with a generic error", async () => {
    const setPresentation = vi.fn(() => true);
    const invoke = registerWith(setPresentation);
    await expect(invoke({
      embedId: "embed-1",
      presentation: { studio: null, variables: { "--matrix-bg": "url(https://tracker.test)" } },
    })).rejects.toThrow("invalid request");
    expect(setPresentation).not.toHaveBeenCalled();
  });
});

describe("EmbedPresentationStore", () => {
  it("is bounded relative to the embed cap and evicts the least recently set entry", () => {
    expect(MAX_STORED_PRESENTATIONS).toBeGreaterThanOrEqual(MAX_TOTAL_EMBEDS);
    const store = new EmbedPresentationStore();
    for (let index = 0; index <= MAX_STORED_PRESENTATIONS; index += 1) store.set(`embed-${index}`, DARK);
    expect(store.size).toBe(MAX_STORED_PRESENTATIONS);
    expect(store.get("embed-0")).toBeUndefined();
    expect(store.get(`embed-${MAX_STORED_PRESENTATIONS}`)).toEqual(DARK);
  });
});
