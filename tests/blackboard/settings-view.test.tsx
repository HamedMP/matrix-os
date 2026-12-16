// @vitest-environment jsdom
// Spec 2797 → Protected core; Decisions → Settings is a view with a
// protected part (D3, T095-T096). Faults caught: account, security, billing,
// AI providers and keys, or recovery drawn by a view instead of the host; a
// reshaped or forked Settings view drawing its own sign-in, key or payment
// screen (by naming a node after one); the default Settings view breaking a
// rule; Settings unreachable when the Settings view cannot open; the rest of
// Settings not being an ordinary view.
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BlackboardView, ViewNode } from "@matrix-os/contracts/blackboard";
import { createBlockCatalog, validateView } from "../../packages/gateway/src/blackboard/validate.js";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../shell/src/blackboard/availability";
import { BlackboardSurface } from "../../shell/src/blackboard/BlackboardSurface";
import { useOpenView } from "../../shell/src/blackboard/host/open-view";
import { useSafeMode } from "../../shell/src/blackboard/host/SafeMode";
import { imitatesProtectedSetting, PROTECTED_SETTINGS, settingsViewForDrawing } from "../../shell/src/blackboard/settings/protected";
import { FakeSocket } from "./shell/realtime-fakes";

vi.mock("../../shell/src/components/Settings", () => ({
  Settings: ({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) =>
    open ? <div role="dialog" aria-label="All of Settings"><button type="button" onClick={() => onOpenChange(false)}>Close all settings</button></div> : null,
}));
vi.mock("../../shell/src/components/settings/sections/BillingSection", () => ({ BillingSection: () => <p>host billing section</p> }));
vi.mock("../../shell/src/components/settings/sections/SecuritySection", () => ({ SecuritySection: () => <p>host security section</p> }));
vi.mock("../../shell/src/components/settings/sections/AgentSection", () => ({ AgentSection: () => <p>host providers section</p> }));
vi.mock("../../shell/src/components/UserButton", () => ({ UserButton: () => <p>host account section</p> }));
vi.mock("../../shell/src/components/AppViewer", () => ({ AppViewer: () => null }));
vi.mock("../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

const SETTINGS_ID = "view_01JFSETT1NGSAAAAAAAAAAAA";
const TEMPLATE = JSON.parse(readFileSync(resolve(__dirname, "../../home/shell-templates/settings.json"), "utf8")) as Omit<BlackboardView, "id">;

/** A Settings view the owner (or a fork) reshaped to draw its own protected screens. */
function reshaped(): BlackboardView {
  const view = structuredClone({ ...TEMPLATE, id: SETTINGS_ID }) as BlackboardView;
  view.root.children = [
    ...view.root.children!,
    { id: "n_my_billing", type: "keyvalue", layout: { span: 6 }, props: { label: "Plan and payment", fields: [{ field: "card" }] }, bind: { record: "apps | first" } },
    { id: "n_keys", type: "layout.stack", layout: { span: 6 }, children: [{ id: "n_key_field", type: "input.text", props: { label: "Paste a key" } }] },
    { id: "n_welcome", type: "text", layout: { span: 12 }, props: { text: "Sign in again to continue" } },
  ];
  return view;
}

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const ids = (node: ViewNode): string[] => [node.id, ...(node.children ?? []).flatMap(ids)];

describe("the default Settings view", () => {
  it("is a kind: os view that passes every rule and names no protected section", () => {
    const view = { ...TEMPLATE, id: SETTINGS_ID } as BlackboardView;
    expect(view.kind).toBe("os");
    expect(validateView(view, { catalog: createBlockCatalog(), author: "owner" })).toEqual([]);
    expect(settingsViewForDrawing(view)).toEqual({ view, refused: [] });
  });
});

describe("the protected part of Settings", () => {
  it("lists exactly account, security, billing, AI providers and keys, and recovery", () => {
    expect(PROTECTED_SETTINGS.map((section) => section.label)).toEqual(["Account", "Security", "Billing", "AI providers and keys", "Recovery"]);
  });

  it("leaves out every node that names a protected section, with what is inside it", () => {
    const { view, refused } = settingsViewForDrawing(reshaped());
    expect(refused.sort()).toEqual(["n_keys", "n_my_billing", "n_welcome"]);
    expect(ids(view!.root)).not.toContain("n_key_field");
    expect(ids(view!.root)).toEqual(expect.arrayContaining(["n_ai_usage", "n_alerts", "n_routines", "n_apps"]));
    for (const words of ["API keys", "Security", "Sign-in", "Delete account", "Safe mode", "AI providers"]) {
      expect(imitatesProtectedSetting({ id: "n_x", type: "text", props: { text: words } }), words).toBe(true);
    }
    expect(imitatesProtectedSetting({ id: "n_routines", type: "list", props: { label: "Routines" } })).toBe(false);
  });

  it("draws nothing of a Settings view whose root names a protected section", () => {
    const view = { ...reshaped(), root: { id: "n_account_page", type: "layout.stack", children: [] } } as BlackboardView;
    expect(settingsViewForDrawing(view)).toEqual({ view: null, refused: ["n_account_page"] });
  });
});

describe("Settings on the blackboard", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let builtinStatus: number;

  const calls = (method: string, suffix: string) =>
    fetchMock.mock.calls.filter(([url, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === method && new URL(String(url)).pathname.endsWith(suffix));

  beforeEach(() => {
    builtinStatus = 201;
    FakeSocket.reset();
    useOpenView.setState({ opened: null });
    useSafeMode.setState({ active: false });
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url);
      const method = init?.method ?? "GET";
      if (pathname === "/api/blackboard/space") return respond({ revision: 1, space: { home: null, views: [], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } });
      if (pathname === "/api/blackboard/builtins/settings" && method === "POST") {
        return builtinStatus >= 400 ? respond({ error: "ENOENT shell-templates" }, builtinStatus) : respond({ viewId: SETTINGS_ID, created: true }, builtinStatus);
      }
      if (pathname === `/api/blackboard/views/${SETTINGS_ID}`) return respond({ view: reshaped(), revision: 1 });
      if (pathname === `/api/blackboard/views/${SETTINGS_ID}/data`) {
        return respond({
          usage: { ok: true, data: [{ date: "2026-12-14", amount: 4.5, kind: "claude" }, { date: "2026-12-15", amount: 2, kind: "codex" }] },
          notifications: { ok: true, data: [] },
          routines: { ok: true, data: [{ id: "rt_1", name: "Morning brief", schedule: "weekdays 07:30", lastRunAt: "", createdAt: "2026-12-01T00:00:00.000Z" }] },
          apps: { ok: true, data: [{ slug: "notes", name: "Notes", description: "", category: "" }] },
        });
      }
      return respond({ error: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function openSettings() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = render(
      <QueryClientProvider client={client}>
        <BlackboardSurface gatewayUrl="http://gateway" />
      </QueryClientProvider>,
    );
    fireEvent.pointerDown(await screen.findByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    return utils;
  }

  it("draws the owner's Settings view, and the protected sections in the host layer from the shell's own sections", async () => {
    const { container } = await openSettings();
    const views = container.querySelector<HTMLElement>("[data-blackboard-views]")!;
    const host = container.querySelector<HTMLElement>("[data-blackboard-host]")!;
    expect(calls("POST", "/api/blackboard/builtins/settings")).toHaveLength(1);
    expect(await within(views).findByText("Morning brief")).toBeTruthy();
    expect(within(views).getByLabelText("Routines")).toBeTruthy();

    const nav = within(host).getByRole("navigation", { name: "Account and security" });
    expect(within(nav).getAllByRole("button").map((button) => button.textContent)).toEqual(["Account", "Security", "Billing", "AI providers and keys", "Recovery", "All settings"]);
    for (const [label, body] of [["Account", "host account section"], ["Security", "host security section"], ["Billing", "host billing section"], ["AI providers and keys", "host providers section"]] as const) {
      fireEvent.click(within(nav).getByRole("button", { name: label }));
      const sheet = within(host).getByRole("dialog", { name: label });
      expect(within(sheet).getByText(body)).toBeTruthy();
      expect(views.contains(sheet)).toBe(false);
    }
  });

  it("never lets the view draw its own billing, key or sign-in screens", async () => {
    const { container } = await openSettings();
    const views = container.querySelector<HTMLElement>("[data-blackboard-views]")!;
    await within(views).findByText("Morning brief");
    for (const nodeId of ["n_my_billing", "n_keys", "n_key_field", "n_welcome"]) {
      expect(views.querySelector(`[data-node-id="${nodeId}"]`), nodeId).toBeNull();
    }
    expect(within(views).queryByText("Plan and payment")).toBeNull();
    expect(within(views).queryByText("Sign in again to continue")).toBeNull();
  });

  it("keeps recovery host-drawn: safe mode from Settings, whatever the view says", async () => {
    const { container } = await openSettings();
    const host = container.querySelector<HTMLElement>("[data-blackboard-host]")!;
    fireEvent.click(await within(host).findByRole("button", { name: "Recovery" }));
    fireEvent.click(within(host).getByRole("button", { name: "Turn on safe mode" }));
    expect(useSafeMode.getState().active).toBe(true);
  });

  it("opens today's Settings for the rest, and when the Settings view cannot open", async () => {
    await openSettings();
    fireEvent.click(await screen.findByRole("button", { name: "All settings" }));
    expect(screen.getByRole("dialog", { name: "All of Settings" })).toBeTruthy();
    cleanup();
    useOpenView.setState({ opened: null });

    builtinStatus = 503;
    await openSettings();
    expect(await screen.findByRole("dialog", { name: "All of Settings" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ENOENT|shell-templates/);
    await waitFor(() => expect(useOpenView.getState().opened).toBeNull());
  });

  it("goes back home from Settings with the system button", async () => {
    await openSettings();
    await screen.findByText("Morning brief");
    fireEvent.pointerDown(screen.getByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Home" }));
    await waitFor(() => expect(screen.queryByText("Morning brief")).toBeNull());
    expect(screen.queryByRole("navigation", { name: "Account and security" })).toBeNull();
    act(() => undefined);
  });
});
