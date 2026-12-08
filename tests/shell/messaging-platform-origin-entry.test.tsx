// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RabbitUnlinkQuerySchema, SlackChannelPageQuerySchema } from "@matrix-os/contracts";
import { createApiClient, type ApiClient } from "../../desktop/src/renderer/src/lib/api";
import type { MessagingClient } from "../../packages/ui/src/messaging/messaging-client";

const mocks = vi.hoisted(() => {
  const legacyGet = vi.fn();
  const legacyApi = { get: legacyGet, forRuntime: () => legacyApi } as unknown as ApiClient;
  return {
    legacyApi, legacyGet, overview: vi.fn((_props: { client: MessagingClient }) => null), messagingV2: false,
    state: { api: legacyApi, userId: "synthetic-owner", authGeneration: 2,
      platformHost: "https://messaging-stage.example.com" as string | undefined, runtimeSlot: "review" },
  };
});
const { state } = mocks;
const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../desktop/src/renderer/src/stores/connection", () => ({ useConnection: (select: (value: typeof state) => unknown) => select(mocks.state) }));
vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({ invoke }));
vi.mock("../../desktop/src/renderer/src/features/support/desktop-feature-flags", () => ({ createDesktopFeatureFlagSource: () => undefined }));
vi.mock("../../desktop/src/renderer/src/features/collaboration/DesktopCollaborationOrganization", () => ({ useDesktopCollaborationApi: () => null }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "synthetic-owner", sessionId: "synthetic-session", getToken: async () => "synthetic-token" }) }));
vi.mock("@/lib/self-host-mode", () => ({ isSelfHostedRuntime: () => false }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));
vi.mock("@/lib/collaboration-organization", () => ({ useShellCollaborationApi: () => null }));
vi.mock("@matrix-os/ui", async () => ({
  ...await import("../../packages/ui/src/messaging/messaging-client"),
  ...await import("../../packages/ui/src/messaging/WhatsAppSettingsPanel"),
  useMessagingV2: () => mocks.messagingV2,
  MessagingOverviewList: mocks.overview,
  SlackStorageNotice: () => null,
}));
afterEach(() => {
  cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks();
  state.platformHost = "https://messaging-stage.example.com";
  state.api = mocks.legacyApi;
  mocks.messagingV2 = false;
});

it("keeps Electron platform links disabled until main-owned authority is available", async () => {
  state.platformHost = undefined;
  mocks.legacyGet.mockResolvedValue({ connected: false, admission: "public" });
  const { default: MessagingSection } = await import("../../desktop/src/renderer/src/features/settings/sections/MessagingSection");
  const view = render(<MessagingSection />);
  expect(screen.queryByRole("link", { name: "Add to Slack" })).toBeNull();
  await screen.findByText("Not connected");
  expect(screen.queryByRole("link", { name: "Connect WhatsApp" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
  state.platformHost = "https://messaging-stage.example.com";
  view.rerender(<MessagingSection />);
  await screen.findByText("Not connected");
  expect(screen.queryByRole("link", { name: "Add to Slack" })).toBeNull();
  expect(screen.getByRole("link", { name: "Connect WhatsApp" }).getAttribute("href")).toBe("https://messaging-stage.example.com/whatsapp/connect");
});

it("injects the Web build origin into real shared Settings links and preserves same-origin authenticated reads", async () => {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_APP_URL", "https://messaging-stage.example.com");
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ connected: false, admission: "public" }) });
  vi.stubGlobal("fetch", fetcher);
  const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
  render(<MessagingSection />);
  await screen.findByText("Not connected");
  expect(screen.queryByRole("link", { name: "Add to Slack" })).toBeNull();
  expect(screen.getByRole("link", { name: "Connect WhatsApp" }).getAttribute("href")).toBe("https://messaging-stage.example.com/whatsapp/connect");
  expect(fetcher).toHaveBeenCalledWith("/api/whatsapp/settings", expect.objectContaining({ headers: { authorization: "Bearer synthetic-token" } }));
});

it("injects Electron's main-owned auth authority independently of selected computer or API link data", async () => {
  mocks.legacyGet.mockResolvedValue({ connected: true, maskedSender: "your WhatsApp account", admission: "public", chatId: "chat_stage" });
  const { default: MessagingSection } = await import("../../desktop/src/renderer/src/features/settings/sections/MessagingSection");
  render(<MessagingSection />);
  await screen.findByText("Connected");
  expect(screen.queryByRole("link", { name: "Add to Slack" })).toBeNull();
  const chat = screen.getByRole("link", { name: "Open Matrix Chat" });
  expect(chat.getAttribute("href")).toBe("https://messaging-stage.example.com/open?chat=chat_stage");
  fireEvent.click(chat);
  expect(invoke).toHaveBeenCalledWith("shell:open-external", { url: chat.getAttribute("href") });
  expect(mocks.legacyGet).toHaveBeenCalledWith("/api/whatsapp/settings", { maxBytes: 4096 });
});

it("uses account-level Messaging URLs while an alternate Electron computer is selected", async () => {
  const page = { channels: [], canEdit: true, nextCursor: null, checkedAt: "2026-12-08T10:00:00.000Z" };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const query = Object.fromEntries(new URL(url).searchParams);
    if (init?.method === "DELETE") {
      return RabbitUnlinkQuerySchema.safeParse(query).success
        ? Response.json({ error: "connection_changed" }, { status: 409 })
        : Response.json({ error: "invalid_query" }, { status: 400 });
    }
    return SlackChannelPageQuerySchema.safeParse(query).success
      ? Response.json(page)
      : Response.json({ error: "invalid_query" }, { status: 400 });
  });
  state.api = createApiClient({ baseUrl: state.platformHost!, getRuntimeSlot: () => state.runtimeSlot, fetchFn: fetcher });
  mocks.messagingV2 = true;
  const { default: MessagingSection } = await import("../../desktop/src/renderer/src/features/settings/sections/MessagingSection");
  render(<MessagingSection />);
  const client = mocks.overview.mock.calls.at(-1)![0].client;

  await expect(client.slack.channels.list("T123", "next")).resolves.toEqual(page);
  const oldConnectionId = "00000000-0000-4000-8000-000000000001";
  await expect(client.rabbit.unlink("telegram", oldConnectionId)).rejects.toMatchObject({ name: "MessagingRequestError", status: 409 });
  expect(fetcher.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([
    ["GET", `${state.platformHost}/api/slack/workspaces/T123/channels?cursor=next`],
    ["DELETE", `${state.platformHost}/api/messaging/rabbit/telegram/connection?connectionId=${oldConnectionId}`],
  ]);
});
