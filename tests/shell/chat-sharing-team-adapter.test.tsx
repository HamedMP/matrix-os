// @vitest-environment jsdom
// ENG-767 spec 2789 §19 100.9, Web host: Chat's Share… (the Chat session header, the Web Studio Chat tab chrome and
// the Studio row menu all mount ChatSharing) wires the shared team Share… to the shell's identities: the selected
// organization and its name, the signed-in owner, the gateway's runtime, the computer label and the
// `team-chat-shares` flag. Faults: the shipped adapter switch on, a flag-off Web calling the team preflight, the owner
// offered as a recipient, create without the confirmed revision or token, a refusal that closes the picker, a project
// Chat shared standalone, and the disabled default changing today's snapshot Share.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SNAPSHOT_PREVIEW, TEAM_SHARE_GRANTS, TEAM_SHARE_SCOPES, TEAM_SHARE_TOKEN,
  teamShareCollaborationApi, teamShareFlags, teamShareWrites,
} from "../fixtures/team-chat-share-api";

const transport = vi.hoisted(() => ({
  collaboration: null as null | ReturnType<typeof import("../fixtures/team-chat-share-api").teamShareCollaborationApi>,
  flags: undefined as undefined | ReturnType<typeof import("../fixtures/team-chat-share-api").teamShareFlags>,
}));

vi.mock("@/lib/collaboration-organization", () => ({ useShellCollaborationApi: () => transport.collaboration }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => transport.flags }));

let ChatSharing: typeof import("../../shell/src/components/chat/ChatSharing").ChatSharing;
let TEAM_CHAT_SHARE_ADAPTER_ENABLED: boolean;
let OrganizationStateProvider: typeof import("../../shell/src/lib/collaboration-organization-state").OrganizationStateProvider;
let OwnerCollaborationParticipantProvider: typeof import("../../shell/src/lib/owner-collaboration-participant").OwnerCollaborationParticipantProvider;

beforeAll(async () => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
  ({ ChatSharing, TEAM_CHAT_SHARE_ADAPTER_ENABLED } = await import("../../shell/src/components/chat/ChatSharing"));
  ({ OrganizationStateProvider } = await import("../../shell/src/lib/collaboration-organization-state"));
  ({ OwnerCollaborationParticipantProvider } = await import("../../shell/src/lib/owner-collaboration-participant"));
});

/** The owner gateway: runtime identity and today's snapshot routes. */
const gatewayFetch = vi.fn(async (input: string | URL) => {
  const path = new URL(String(input)).pathname;
  const body = path === "/api/system/info"
    ? { runtime: { handle: "owner", runtimeSlot: "primary", machineId: "10000000-0000-4000-8000-000000000001" }, capabilities: { collaboration: true } }
    : path === "/api/chats/chat_one/shares/preview" ? SNAPSHOT_PREVIEW
    : path === "/api/chats/chat_one/shares" ? { shares: [] } : null;
  if (!body) throw new Error(`Unexpected gateway request ${path}`);
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
});

function renderShare(options: { enabled?: boolean; projectId?: string } = {}) {
  render(<OwnerCollaborationParticipantProvider actorId="user_owner">
    <OrganizationStateProvider value={{ status: "member", organizationId: "org_team", organizationName: "Matrix Team" }}>
      <ChatSharing chatId="chat_one" computerName="Studio Mac"
        chat={{ title: "Release notes", projectId: options.projectId ?? null, projectName: "Matrix" }}
        {...(options.enabled === undefined ? {} : { teamShareAdapterEnabled: options.enabled })} />
    </OrganizationStateProvider>
  </OwnerCollaborationParticipantProvider>);
}

const chatPreflights = () => transport.collaboration!.post.mock.calls
  .filter(([path, body]) => path === `${TEAM_SHARE_SCOPES}/preflight` && (body as { kind?: string }).kind === "chat").length;

/** Runtime known: the legacy live-access control (mounted today) has made its one owner preflight for an existing scope. */
async function settled() {
  await vi.waitFor(() => expect(chatPreflights()).toBe(1));
}

describe("Web Chat Share… team adapter", () => {
  beforeEach(() => {
    transport.collaboration = teamShareCollaborationApi();
    transport.flags = teamShareFlags(true);
    vi.stubGlobal("fetch", gatewayFetch);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("ships disabled: Share… opens today's snapshot without any team request", async () => {
    expect(TEAM_CHAT_SHARE_ADAPTER_ENABLED).toBe(false);
    renderShare({ projectId: "proj_matrix" });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Chat" })).toBeVisible();
    expect(chatPreflights()).toBe(1);
    expect(teamShareWrites(transport.collaboration!)).toEqual([]);
    expect(transport.collaboration!.get).not.toHaveBeenCalledWith("/api/organizations/org_team/members");
    expect(transport.flags!.subscribe).not.toHaveBeenCalled();
  });

  it("keeps the snapshot, without a team preflight, when the team-chat-shares flag is off", async () => {
    transport.flags = teamShareFlags(false);
    renderShare({ enabled: true });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Chat" })).toBeVisible();
    expect(chatPreflights()).toBe(1);
  });

  it("opens the picker for a standalone Chat with the organization, computer and members, and publishes the choice", async () => {
    renderShare({ enabled: true });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    expect(picker).toHaveTextContent("Studio Mac · Matrix Team");
    expect(within(picker).queryByText("Me")).toBeNull();
    expect(chatPreflights()).toBe(2);

    fireEvent.click(within(picker).getByRole("radio", { name: "Everyone in Matrix Team" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Share with everyone in Matrix Team" }));
    await within(picker).findByRole("button", { name: "Shared" });
    expect(teamShareWrites(transport.collaboration!)).toEqual([
      [TEAM_SHARE_SCOPES, { kind: "chat", resourceId: "chat_one", organizationId: "org_team", clientRequestId: expect.any(String), expectedRevision: "7", confirmationToken: TEAM_SHARE_TOKEN }],
      [TEAM_SHARE_GRANTS, { clientRequestId: expect.any(String), expectedRevision: "1", audience: { kind: "organization" }, preset: "viewer" }],
    ]);
  });

  it("keeps the picker open after a refused create", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    transport.collaboration = teamShareCollaborationApi({ create: async () => { throw new Error("CollaborationUnavailable"); } });
    renderShare({ enabled: true });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    fireEvent.click(within(picker).getByRole("checkbox", { name: "Bo" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Share with 1 person" }));
    expect(await within(picker).findByRole("alert")).toHaveTextContent("Couldn’t share this resource.");
    expect(screen.getByRole("region", { name: "Share Release notes" })).toBeVisible();
    expect(transport.collaboration!.post.mock.calls.some(([path]) => path === TEAM_SHARE_GRANTS)).toBe(false);
    warn.mockRestore();
  });

  it("opens the project's existing access for a project Chat", async () => {
    renderShare({ enabled: true, projectId: "proj_matrix" });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Matrix" })).toBeVisible();
    expect(chatPreflights()).toBe(1);
    expect(screen.queryByRole("region", { name: "Share Release notes" })).toBeNull();
  });
});
