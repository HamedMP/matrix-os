// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WebChatDefaults from "../../shell/src/components/settings/sections/WebChatDefaults";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { webProviderSettingsIdentityKey } from "../../shell/src/lib/provider-settings-identity";
import DesktopChatDefaults from "../../desktop/src/renderer/src/features/settings/DesktopChatDefaults";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { desktopRequestSessionKey, DESKTOP_REQUEST_SESSION_HEADER } from "../../desktop/src/shared/request-session";
import { createWs5TestApp } from "../gateway/ws5/ws5-test-app";
import { chatDefaultsCatalog } from "../ui/chat/chat-defaults-fixtures";
import { choose, stubPointerCapture } from "../ui/messaging/select-helper";

const flags = vi.hoisted(() => ({ chat: true }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flags.chat }));
vi.mock("../../shell/src/lib/shell-auth-identity", () => ({
  useShellAuthIdentity: () => ({ isLoaded: true, userId: "web_owner", sessionId: "web_session" }),
}));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => flags.chat }));
afterEach(() => { cleanup(); flags.chat = true; vi.unstubAllGlobals(); });

it("shares the owner's new-chat default between Web and session-bound Electron on the mounted gateway", async () => {
  stubPointerCapture();
  const gateway = await createWs5TestApp();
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
  const web = () => render(<WebChatDefaults gateway={getGatewayUrl()} identity={webProviderSettingsIdentityKey()} />);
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
