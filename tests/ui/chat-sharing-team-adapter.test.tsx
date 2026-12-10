// @vitest-environment jsdom
// ENG-767 spec 2789 §19 100.9 (Figma `3662:2`): Chat's Share… on Web and Electron. With the team adapter enabled, a
// standalone Chat opens WS-11's common picker (Viewer default) that becomes ready only after the owner runtime's
// eligible preflight, and Share creates the org-bound Chat scope at the confirmed revision, then the preset grants.
// A project Chat opens its project's existing access instead. Disabled (the shipped default), Share… stays the
// read-only snapshot. Faults: the picker ready before an eligible preflight, create without the picker's version or
// the preflight token, the wrong preset per role, a refusal that closes the picker or shows the server's text, a
// project Chat shared standalone, and the disabled adapter changing today's snapshot Share.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ChatSharingButton } from "../../packages/ui/src/chat/ChatSharingButton";
import { requestChatAction } from "../../packages/ui/src/chat/chat-action-request";
import {
  SNAPSHOT_PREVIEW, TEAM_SHARE_RUNTIME_ID, TEAM_SHARE_SCOPE_ID, TEAM_SHARE_SCOPES, TEAM_SHARE_TOKEN,
  teamShareCollaborationApi, teamShareWrites,
} from "../fixtures/team-chat-share-api";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
});

const runtimeId = TEAM_SHARE_RUNTIME_ID;
const scopeId = TEAM_SHARE_SCOPE_ID;
const token = TEAM_SHARE_TOKEN;
const scopes = TEAM_SHARE_SCOPES;
const collaborationApi = teamShareCollaborationApi;

function snapshotApi() {
  return {
    baseUrl: "https://gateway.test",
    get: vi.fn(async (path: string) => path.endsWith("/preview")
      ? SNAPSHOT_PREVIEW
      : { shares: [] }),
    post: vi.fn(),
    delete: vi.fn(),
  };
}

function renderShare(collaboration: ReturnType<typeof collaborationApi>, options: { enabled?: boolean; projectId?: string } = {}) {
  const snapshot = snapshotApi();
  const view = render(<ChatSharingButton api={snapshot} chatId="chat_one" handle="owner" runtimeSlot="primary"
    platformHost="https://app.matrix-os.com" copyText={vi.fn()}
    teamShare={{
      enabled: options.enabled ?? true, api: collaboration, runtimeId,
      organization: { id: "org_team", name: "Matrix Team" }, ownerActorId: "user_owner",
      chat: { title: "Release notes", projectId: options.projectId ?? null, projectName: "Matrix" }, computerName: "Studio Mac",
    }} />);
  return { ...view, snapshot };
}

describe("Chat Share… with the team adapter", () => {
  it("opens the picker for a standalone Chat, ready only after the eligible preflight, with Viewer chosen", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const collaboration = collaborationApi({ preflight: () => new Promise((resolve) => { answer = resolve; }) });
    renderShare(collaboration);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(screen.queryByRole("region", { name: "Share Release notes" })).toBeNull();
    expect(collaboration.post).toHaveBeenCalledWith(`${scopes}/preflight`, { kind: "chat", resourceId: "chat_one", organizationId: "org_team" });

    await act(async () => { answer({ eligible: true, resourceRevision: "7", confirmationToken: token }); });
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    expect(picker).toHaveTextContent("Studio Mac · Matrix Team");
    expect(within(picker).getByRole("radio", { name: "Viewer" })).toBeChecked();
    expect(within(picker).queryByText("Me")).toBeNull();
    expect(within(picker).queryByText("Sharing is unavailable for this resource.")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Share Chat" })).toBeNull();
  });

  it("keeps the picker locked when the preflight is not eligible", async () => {
    const collaboration = collaborationApi({ preflight: async () => ({ eligible: false, reason: "active_work", resourceRevision: "7" }) });
    renderShare(collaboration);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    expect(within(picker).getByText("Sharing is unavailable for this resource.")).toBeVisible();
    expect(within(picker).getByRole("button", { name: "Share" })).toBeDisabled();
  });

  it("creates the Chat scope at the confirmed version with the token, then contributor grants for the chosen people", async () => {
    const collaboration = collaborationApi();
    renderShare(collaboration);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    fireEvent.click(within(picker).getByRole("checkbox", { name: "Ana" }));
    fireEvent.click(within(picker).getByRole("checkbox", { name: "Bo" }));
    fireEvent.click(within(picker).getByRole("radio", { name: "Editor" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Share with 2 people" }));

    expect(await within(picker).findByRole("button", { name: "Shared" })).toBeDisabled();
    expect(teamShareWrites(collaboration)).toEqual([
      [scopes, { kind: "chat", resourceId: "chat_one", organizationId: "org_team", clientRequestId: expect.any(String), expectedRevision: "7", confirmationToken: token }],
      [`/api/collaboration/scopes/${scopeId}/grants`, { clientRequestId: expect.any(String), expectedRevision: "1", audience: { kind: "member", actorId: "user_ana" }, preset: "contributor" }],
      [`/api/collaboration/scopes/${scopeId}/grants`, { clientRequestId: expect.any(String), expectedRevision: "2", audience: { kind: "member", actorId: "user_bo" }, preset: "contributor" }],
    ]);
  });

  it("grants the whole organization the viewer preset by default", async () => {
    const collaboration = collaborationApi();
    renderShare(collaboration);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    fireEvent.click(within(picker).getByRole("radio", { name: "Everyone in Matrix Team" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Share with everyone in Matrix Team" }));
    await within(picker).findByRole("button", { name: "Shared" });
    expect(collaboration.post).toHaveBeenLastCalledWith(`/api/collaboration/scopes/${scopeId}/grants`,
      { clientRequestId: expect.any(String), expectedRevision: "1", audience: { kind: "organization" }, preset: "viewer" });
  });

  it("keeps the picker open with fixed copy after a 409 refusal and refreshes eligibility", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const collaboration = collaborationApi({ create: async () => { throw new Error("Collaboration state changed: project_access"); } });
    renderShare(collaboration);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    fireEvent.click(within(picker).getByRole("radio", { name: "Everyone in Matrix Team" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Share with everyone in Matrix Team" }));

    expect(await within(picker).findByRole("alert")).toHaveTextContent("Couldn’t share this resource. Review the audience and try again.");
    expect(screen.getByRole("region", { name: "Share Release notes" })).toBeVisible();
    expect(document.body).not.toHaveTextContent("project_access");
    expect(collaboration.post.mock.calls.filter(([path]) => path.endsWith("/preflight"))).toHaveLength(2);
    expect(collaboration.post.mock.calls.some(([path]) => path.endsWith("/grants"))).toBe(false);
    warn.mockRestore();
  });

  it("tells the owner to review again when a stale revision is refreshed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let version = 7;
    const collaboration = collaborationApi({
      preflight: async () => ({ eligible: true, resourceRevision: String(version), confirmationToken: token }),
      create: async () => { version = 8; throw new Error("CollaborationUnavailable"); },
    });
    renderShare(collaboration);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const picker = await screen.findByRole("region", { name: "Share Release notes" });
    fireEvent.click(within(picker).getByRole("radio", { name: "Everyone in Matrix Team" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Share with everyone in Matrix Team" }));
    expect(await screen.findByText("This Chat changed. Review the audience and share again.")).toBeVisible();
    expect(screen.getByRole("region", { name: "Share Release notes" })).toBeVisible();
    warn.mockRestore();
  });

  it("opens the project's existing access for a project Chat, with no Chat preflight and no picker", async () => {
    const collaboration = collaborationApi();
    renderShare(collaboration, { projectId: "proj_matrix" });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Matrix" })).toBeVisible();
    expect(collaboration.post).toHaveBeenCalledWith(`${scopes}/preflight`, { kind: "project", resourceId: "proj_matrix", organizationId: "org_team" });
    expect(collaboration.post.mock.calls.some(([, body]) => (body as { kind?: string }).kind === "chat")).toBe(false);
    expect(screen.queryByRole("region", { name: "Share Release notes" })).toBeNull();
  });

  it("starts the same flow from the Studio row menu's Share…", async () => {
    const collaboration = collaborationApi();
    renderShare(collaboration);
    act(() => requestChatAction("chat_one", "share"));
    expect(await screen.findByRole("region", { name: "Share Release notes" })).toBeVisible();
  });

  it("keeps today's snapshot Share when the owner runtime has no team Chat sharing", async () => {
    const collaboration = collaborationApi({ preflight: async () => ({ eligible: false, reason: "unsupported", resourceRevision: "0" }) });
    const { snapshot } = renderShare(collaboration);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Chat" })).toBeVisible();
    expect(snapshot.get).toHaveBeenCalledWith("/api/chats/chat_one/shares/preview");
  });

  it("keeps today's snapshot Share, without any team request, when the adapter is disabled", async () => {
    const collaboration = collaborationApi();
    const { snapshot } = renderShare(collaboration, { enabled: false, projectId: "proj_matrix" });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("dialog", { name: "Share Chat" })).toBeVisible();
    expect(snapshot.get).toHaveBeenCalledWith("/api/chats/chat_one/shares/preview");
    expect(collaboration.post).not.toHaveBeenCalled();
    expect(collaboration.get).not.toHaveBeenCalled();
  });

  it("closes the picker with Escape", async () => {
    renderShare(collaborationApi());
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await screen.findByRole("region", { name: "Share Release notes" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Share Release notes" })).toBeNull());
  });
});
