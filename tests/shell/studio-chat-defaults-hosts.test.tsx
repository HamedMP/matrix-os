// @vitest-environment jsdom
import React from "react";
import { renderToString } from "react-dom/server";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WebChatDefaults from "../../shell/src/components/settings/sections/WebChatDefaults";
import { HostedChatDefaultsSession } from "../../shell/src/components/settings/sections/chat-defaults-session";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import DesktopChatDefaults from "../../desktop/src/renderer/src/features/settings/DesktopChatDefaults";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { desktopRequestSessionKey, DESKTOP_REQUEST_SESSION_HEADER } from "../../desktop/src/shared/request-session";
import { createWs5TestApp, WS5_TEST_ENV } from "../gateway/ws5/ws5-test-app";
import { createChatDefaultsRoutes } from "../../packages/gateway/src/chat/chat-defaults-routes";
import { ChatDefaultsRepository } from "../../packages/gateway/src/chat/chat-defaults-repository";
import { chatDefaultsCatalog } from "../ui/chat/chat-defaults-fixtures";
import { choose, stubPointerCapture } from "../ui/messaging/select-helper";

const flags = vi.hoisted(() => ({ chat: true }));
const clerk = vi.hoisted(() => ({ user: { id: "owner_a" }, session: { id: "session_a", getToken: async () => "local-fixture" } }));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => clerk }));
const authority = vi.hoisted(() => ({ gatewayUrl: "", authorityKey: "runtime-a", isCurrentAuthority: () => true }));
vi.mock("../../shell/src/stores/chat-context", () => ({ useChatContext: () => authority }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flags.chat }));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => flags.chat }));
afterEach(() => { cleanup(); flags.chat = true; authority.gatewayUrl = ""; clerk.user.id = "owner_a"; clerk.session.id = "session_a";
  window.history.replaceState({}, "", "/"); vi.unstubAllGlobals(); });

it("waits for the browser origin before rendering Web Defaults on hydration", async () => {
  authority.gatewayUrl = getGatewayUrl();
  const request = vi.fn(async (input: string) => Response.json(
    input.includes("chat-providers") ? chatDefaultsCatalog() : { revision: 0, newChat: null, projects: {} },
  ));
  vi.stubGlobal("fetch", request);
  const component = <WebChatDefaults />;
  const container = document.createElement("div");
  container.innerHTML = renderToString(component);
  expect(container.textContent).toBe("");
  expect(request).not.toHaveBeenCalled();

  const onRecoverableError = vi.fn();
  const view = render(component, { container, hydrate: true, onRecoverableError });
  expect(await view.findByRole("combobox")).toBeTruthy();
  expect(onRecoverableError).not.toHaveBeenCalled();
});

it("shares the owner's new-chat default between Web and session-bound Electron on the mounted gateway", async () => {
  stubPointerCapture();
  const gateway = await createWs5TestApp();
  authority.gatewayUrl = getGatewayUrl();
  const session = { runtimeSlot: "primary", authGeneration: 7 };
  const route = async (url: string, init?: RequestInit) => {
    const target = new URL(url);
    if (target.pathname === "/api/chat-providers") return Response.json(chatDefaultsCatalog());
    if (target.pathname === "/api/workspace/projects") return Response.json({ projects: [{ id: "proj_labs", name: "Design lab" }] });
    return gateway.app.request(target.pathname, init);
  };
  const webFetch = vi.fn(route);
  vi.stubGlobal("fetch", webFetch);
  const desktopFetch = vi.fn((url: string, init?: RequestInit) => {
    expect(new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey(session));
    return route(url, init);
  });
  const api = createApiClient({ baseUrl: getGatewayUrl(), getRuntimeSlot: () => "primary", fetchFn: desktopFetch });
  const web = () => render(<WebChatDefaults />);
  const desktop = () => render(<DesktopChatDefaults api={api} {...session} isIdentityCurrent={() => true} />);
  try {
    flags.chat = false;
    web(); desktop();
    expect(webFetch).not.toHaveBeenCalled();
    expect(desktopFetch).not.toHaveBeenCalled();
    cleanup();
    flags.chat = true;
    web();
    await screen.findByRole("combobox");
    await choose("New chats use", "Claude fixture · Claude Opus 5");
    await waitFor(() => expect(screen.getByRole("combobox").textContent).toContain("Claude Opus 5"));
    fireEvent.click(screen.getByRole("button", { name: "Manage project models" }));
    await screen.findByRole("combobox", { name: "Project" });
    await choose("Project", "Design lab");
    await choose("Model for Design lab", "Claude fixture · Claude Sonnet 5");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Model for Design lab" }).textContent).toContain("Claude Sonnet 5"));
    cleanup();
    const owner = gateway.owner().ownerId;
    gateway.actAs("other_owner");
    desktop();
    expect((await screen.findByRole("combobox")).textContent).toContain("Last choice");
    cleanup();
    gateway.actAs(owner);
    desktop();
    expect((await screen.findByRole("combobox")).textContent).toContain("Claude Opus 5");
    fireEvent.click(screen.getByRole("button", { name: "Manage project models" }));
    await screen.findByRole("combobox", { name: "Project" });
    await choose("Project", "Design lab");
    expect(screen.getByRole("combobox", { name: "Model for Design lab" }).textContent).toContain("Claude Sonnet 5");
    await choose("Model for Design lab", "Use project recall");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Model for Design lab" }).textContent).toContain("Use project recall"));
    await choose("New chats use", "Last choice on this device");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "New chats use" }).textContent).toContain("Last choice"));
    cleanup();
    web();
    expect((await screen.findByRole("combobox")).textContent).toContain("Last choice");
    expect(await gateway.request("/api/chat/defaults", "GET")).toEqual({ revision: 4, newChat: null, projects: {} });
  } finally { cleanup(); await gateway.destroy(); }
});

it("keeps Settings on the Chat computer after shared navigation rewrites the browser URL", async () => {
  authority.gatewayUrl = window.location.origin + "/vm/design";
  window.history.replaceState({}, "", "/shared/project/demo");
  const reads: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    reads.push(url.pathname);
    return Response.json(url.pathname.endsWith("/chat-providers") ? chatDefaultsCatalog() : { revision: 0, newChat: null, projects: {} });
  });
  render(<WebChatDefaults />);
  await screen.findByRole("combobox");
  expect(reads).toEqual(["/vm/design/api/chat/defaults", "/vm/design/api/chat-providers"]);
});

it("discards a stale managed Settings choice when Clerk switches accounts before the control unmounts", async () => {
  stubPointerCapture();
  authority.gatewayUrl = getGatewayUrl();
  const reads: Headers[] = [];
  const writes = vi.fn();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.endsWith("/api/system/info")) return Response.json({ runtime: { handle: "design", runtimeSlot: "primary", machineId: "machine_design" } });
    if (init?.method === "PUT") writes();
    reads.push(new Headers(init?.headers));
    return Response.json(input.includes("chat-providers") ? chatDefaultsCatalog() : { revision: 0, newChat: null, projects: {} });
  });
  render(<HostedChatDefaultsSession userId="owner_a" sessionId="session_a">
    <WebChatDefaults />
  </HostedChatDefaultsSession>);
  await screen.findByRole("combobox");
  clerk.user.id = "owner_b";
  clerk.session.id = "session_b";
  await choose("New chats use", "Claude fixture · Claude Opus 5");
  await screen.findByText(/Could not save your choice/);
  expect(writes).not.toHaveBeenCalled();
  expect(reads.every(headers => headers.get("Authorization") === "Bearer local-fixture")).toBe(true);
});

it("saves to the computer selected by the hosted app session at an unqualified shell URL", async () => {
  stubPointerCapture();
  window.history.replaceState({}, "", "/?runtime=review");
  authority.gatewayUrl = getGatewayUrl();
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    calls.push(path);
    if (path === "/api/system/info") {
      expect(init?.credentials).toBe("same-origin");
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      return Response.json({ runtime: { handle: "design", runtimeSlot: "review", machineId: "machine_design" } });
    }
    if (init?.method === "PUT") {
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
      expect(JSON.parse(String(init.body)).expectedTarget).toEqual({ ownerId: "owner_a", machineId: "machine_design", runtimeSlot: "review" });
    } else expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer local-fixture");
    if (path.endsWith("chat-providers")) return Response.json(chatDefaultsCatalog());
    const selection = init?.body ? JSON.parse(String(init.body)).selection : null;
    return Response.json({ revision: selection ? 1 : 0, newChat: selection, projects: {} });
  });
  render(<HostedChatDefaultsSession userId="owner_a" sessionId="session_a"><WebChatDefaults /></HostedChatDefaultsSession>);
  await screen.findByRole("combobox");
  await choose("New chats use", "Claude fixture · Claude Opus 5");
  await waitFor(() => expect(screen.getByRole("combobox").textContent).toContain("Claude Opus 5"));
  expect(calls).toEqual(["/api/system/info", "/vm/design/~runtime/review/api/chat/defaults",
    "/vm/design/~runtime/review/api/chat-providers", "/api/system/info", "/api/chat/defaults/new-chat"]);
});

it("refuses a stale choice when the app-session computer changes under the same Clerk session", async () => {
  stubPointerCapture();
  authority.gatewayUrl = getGatewayUrl();
  let slot = "review";
  const writes = vi.fn();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.endsWith("/api/system/info")) return Response.json({ runtime: { handle: "design", runtimeSlot: slot, machineId: "machine_design" } });
    if (init?.method === "PUT") writes();
    return Response.json(input.includes("chat-providers") ? chatDefaultsCatalog() : { revision: 0, newChat: null, projects: {} });
  });
  render(<HostedChatDefaultsSession userId="owner_a" sessionId="session_a"><WebChatDefaults /></HostedChatDefaultsSession>);
  await screen.findByRole("combobox");
  slot = "primary";
  await choose("New chats use", "Claude fixture · Claude Opus 5");
  await screen.findByText(/Reload Settings to check the selected computer/);
  expect(writes).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("combobox");
});

it("refuses a hosted save at the gateway if the cookie selects another computer at write admission", async () => {
  stubPointerCapture();
  authority.gatewayUrl = getGatewayUrl();
  const fixture = await createWs5TestApp("owner_a");
  const routes = createChatDefaultsRoutes({
    repository: new ChatDefaultsRepository(fixture.fixture.db as never), env: WS5_TEST_ENV,
    getPrincipal: () => ({ source: "platform-verified", userId: "owner_a" }),
    runtimeIdentity: () => ({ machineId: "other_machine", runtimeSlot: "primary" }),
    providerCatalog: { getCatalog: async () => chatDefaultsCatalog() },
  });
  let writeStatus: number | undefined;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (path.endsWith("/api/system/info")) return Response.json({ runtime: { handle: "design", runtimeSlot: "review", machineId: "machine_design" } });
    if (path.endsWith("/api/chat-providers")) return Response.json(chatDefaultsCatalog());
    if (init?.method === "PUT") {
      const response = await routes.request("/api/chat/defaults/new-chat", init);
      writeStatus = response.status;
      return response;
    }
    return routes.request("/api/chat/defaults");
  });
  try {
    render(<HostedChatDefaultsSession userId="owner_a" sessionId="session_a"><WebChatDefaults /></HostedChatDefaultsSession>);
    await screen.findByRole("combobox");
    await choose("New chats use", "Claude fixture · Claude Opus 5");
    await waitFor(() => expect(writeStatus).toBe(409));
    await screen.findByRole("button", { name: "Retry" });
    expect(await (await routes.request("/api/chat/defaults")).json()).toEqual({ revision: 0, newChat: null, projects: {} });
  } finally { cleanup(); await fixture.destroy(); }
});
