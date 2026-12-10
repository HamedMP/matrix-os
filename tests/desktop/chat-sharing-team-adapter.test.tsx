// @vitest-environment jsdom
// ENG-767 spec 2789 §19 100.9, Electron Desktop host: Chat's Share… (WorkTab chrome, the Chat workspace header and the
// Studio row menu all mount this button) wires the shared team Share… to the trusted-core identities: the selected
// organization and its name, the signed-in owner, the gateway's runtime, the `team-chat-shares` flag and Desktop's
// popover layer. Faults: the shipped adapter switch on, a flag-off Desktop calling the owner preflight, the owner
// offered as a recipient, create without the confirmed revision or token, a refusal that closes the picker, a project
// Chat shared standalone, and the disabled default changing today's snapshot Share.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SNAPSHOT_PREVIEW, TEAM_SHARE_GRANTS, TEAM_SHARE_SCOPES, TEAM_SHARE_TOKEN,
  teamShareCollaborationApi, teamShareFlags, teamShareWrites,
} from "../fixtures/team-chat-share-api";

const transport = vi.hoisted(() => ({
  collaboration: null as null | ReturnType<typeof import("../fixtures/team-chat-share-api").teamShareCollaborationApi>,
  flags: undefined as undefined | ReturnType<typeof import("../fixtures/team-chat-share-api").teamShareFlags>,
}));

vi.mock("../../desktop/src/renderer/src/lib/collaboration", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createDesktopCollaborationApi: () => transport.collaboration,
  releaseDesktopCollaborationApi: () => undefined,
}));
vi.mock("../../desktop/src/renderer/src/features/support/desktop-feature-flags", () => ({
  createDesktopFeatureFlagSource: () => transport.flags,
}));

let ChatSharingButton: typeof import("../../desktop/src/renderer/src/features/chat/ChatSharingButton").ChatSharingButton;
let TEAM_CHAT_SHARE_ADAPTER_ENABLED: boolean;
let useConnection: typeof import("../../desktop/src/renderer/src/stores/connection").useConnection;

beforeAll(async () => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
  ({ ChatSharingButton, TEAM_CHAT_SHARE_ADAPTER_ENABLED } = await import("../../desktop/src/renderer/src/features/chat/ChatSharingButton"));
  ({ useConnection } = await import("../../desktop/src/renderer/src/stores/connection"));
});

function gateway() {
  return {
    get: vi.fn(async (path: string) => {
      if (path === "/api/system/info") return { runtime: { machineId: "10000000-0000-4000-8000-000000000001" }, capabilities: { collaboration: true } };
      if (path === "/api/chats/chat_one/shares/preview") return SNAPSHOT_PREVIEW;
      if (path === "/api/chats/chat_one/shares") return { shares: [] };
      throw new Error(`Unexpected gateway GET ${path}`);
    }),
    post: vi.fn(),
    delete: vi.fn(),
  };
}

function renderShare(options: { enabled?: boolean; projectId?: string } = {}) {
  const api = gateway();
  render(<ChatSharingButton api={api as never} chatId="chat_one" copyText={async () => undefined}
    chat={{ title: "Release notes", projectId: options.projectId ?? null, projectName: "Matrix" }}
    {...(options.enabled === undefined ? {} : { teamShareAdapterEnabled: options.enabled })} />);
  return api;
}

const chatPreflights = () => transport.collaboration!.post.mock.calls
  .filter(([path, body]) => path === `${TEAM_SHARE_SCOPES}/preflight` && (body as { kind?: string }).kind === "chat").length;

/**
 * The runtime is known once the legacy live-access control (mounted today) has made its one owner preflight for an
 * existing scope; Share… is pressed after that, so every later Chat preflight is the team Share…'s own.
 */
async function settled(options: { organizations?: boolean } = {}) {
  await vi.waitFor(() => expect(chatPreflights()).toBe(1));
  if (options.organizations) await vi.waitFor(() => expect(transport.collaboration!.get).toHaveBeenCalledWith("/api/organizations"));
}

describe("Electron Desktop Chat Share… team adapter", () => {
  beforeEach(() => {
    transport.collaboration = teamShareCollaborationApi();
    transport.flags = teamShareFlags(true);
    useConnection.setState({
      api: null, platformHost: "https://app.matrix-os.com", organizationId: "org_team", organizationStatus: "member",
      handle: "owner", runtimeSlot: "primary", userId: "user_owner",
    });
  });

  it("ships disabled: Share… opens today's snapshot without any team request", async () => {
    expect(TEAM_CHAT_SHARE_ADAPTER_ENABLED).toBe(false);
    const api = renderShare({ projectId: "proj_matrix" });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Chat" })).toBeVisible();
    expect(api.get).toHaveBeenCalledWith("/api/chats/chat_one/shares/preview");
    expect(chatPreflights()).toBe(1);
    expect(teamShareWrites(transport.collaboration!)).toEqual([]);
    expect(transport.collaboration!.get).not.toHaveBeenCalledWith("/api/organizations");
    expect(transport.flags!.subscribe).not.toHaveBeenCalled();
  });

  it("keeps the snapshot, without a team preflight, when the team-chat-shares flag is off", async () => {
    transport.flags = teamShareFlags(false);
    renderShare({ enabled: true });
    await settled({ organizations: true });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Chat" })).toBeVisible();
    expect(chatPreflights()).toBe(1);
  });

  it("opens the picker for a standalone Chat with the organization's name and members, and publishes the choice", async () => {
    renderShare({ enabled: true });
    await settled({ organizations: true });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    expect(picker).toHaveTextContent("This computer · Matrix Team");
    expect(within(picker).queryByText("Me")).toBeNull();
    expect(chatPreflights()).toBe(2);

    fireEvent.click(within(picker).getByRole("checkbox", { name: "Ana" }));
    fireEvent.click(within(picker).getByRole("radio", { name: "Editor" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Share with 1 person" }));
    await within(picker).findByRole("button", { name: "Shared" });
    expect(teamShareWrites(transport.collaboration!)).toEqual([
      [TEAM_SHARE_SCOPES, { kind: "chat", resourceId: "chat_one", organizationId: "org_team", clientRequestId: expect.any(String), expectedRevision: "7", confirmationToken: TEAM_SHARE_TOKEN }],
      [TEAM_SHARE_GRANTS, { clientRequestId: expect.any(String), expectedRevision: "1", audience: { kind: "member", actorId: "user_ana" }, preset: "contributor" }],
    ]);
  });

  it("keeps the picker open after a refused create", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    transport.collaboration = teamShareCollaborationApi({ create: async () => { throw new Error("CollaborationUnavailable"); } });
    renderShare({ enabled: true });
    await settled({ organizations: true });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    fireEvent.click(within(picker).getByRole("radio", { name: /Everyone in/ }));
    fireEvent.click(within(picker).getByRole("button", { name: /^Share with everyone in / }));
    expect(await within(picker).findByRole("alert")).toHaveTextContent("Couldn’t share this resource.");
    expect(screen.getByRole("region", { name: "Share Release notes" })).toBeVisible();
    expect(transport.collaboration!.post.mock.calls.some(([path]) => path === TEAM_SHARE_GRANTS)).toBe(false);
    warn.mockRestore();
  });

  it("opens the project's existing access for a project Chat", async () => {
    renderShare({ enabled: true, projectId: "proj_matrix" });
    await settled({ organizations: true });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Matrix" })).toBeVisible();
    expect(chatPreflights()).toBe(1);
    expect(screen.queryByRole("region", { name: "Share Release notes" })).toBeNull();
  });
});
