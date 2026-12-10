// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderShareButton, folderRegistrationFromResponse, type FolderRegistration, type FolderShareAuthority, type FolderShareReview } from "../../packages/ui/src/studio/folder-page/FolderShareButton.js";

afterEach(cleanup);

const PREFLIGHT = "/api/collaboration/runtimes/rt_1/scopes/preflight";
const MEMBERS = "/api/organizations/org_team/members";
const ORG = { id: "org_team", name: "Team" };
/** The picker's confirmation after picking one person: "Share", or "Share with 1 person" after WS-11's 100.1 label change. */
const PICKER_SHARE = /^Share( with 1 person)?$/;

function member(id: string, name: string) {
  return { actorId: `user_${id}`, displayName: name, role: "org:member", joinedAt: "2026-12-01T00:00:00.000Z" };
}

function api() {
  const post = vi.fn(async (_path: string, _body: unknown) => ({ eligible: true, resourceRevision: "1765400000000", confirmationToken: "t".repeat(64) }));
  const get = vi.fn(async (_path: string) => ({ members: [member("owner", "Me"), member("ana", "Ana"), member("bo", "Bo")] }));
  return { baseUrl: "https://platform.test", get, post, delete: vi.fn() };
}

const registered = async (): Promise<FolderRegistration> => ({ ok: true, path: "code/kiki-tools/web", projectId: "proj_web" });

function authority() {
  const review: FolderShareReview = {
    items: [{ path: "README.md", kind: "file" }, { path: "src", kind: "folder" }], total: 42,
    expectedRevisions: { scope: "0", resource: "1765400000000" }, confirmationToken: "c".repeat(64),
  };
  return {
    preflight: vi.fn(async (_input: unknown, _signal: AbortSignal) => review),
    publish: vi.fn(async (_input: unknown, _signal: AbortSignal) => undefined),
  };
}

function renderButton(register: () => Promise<FolderRegistration> = registered, options: { collaboration?: ReturnType<typeof api>; onRegistered?: () => void; folderAuthority?: FolderShareAuthority } = {}) {
  const collaboration = options.collaboration ?? api();
  const onRegistered = options.onRegistered ?? vi.fn();
  render(<FolderShareButton api={collaboration} runtimeId="rt_1" organization={ORG} ownerActorId="user_owner" computerName="Main computer"
    path="code/kiki-tools/web" folderName="web" register={register} onRegistered={onRegistered}
    {...(options.folderAuthority ? { authority: options.folderAuthority } : {})} />);
  return { collaboration, onRegistered };
}

async function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
  return screen.findByRole("heading", { name: "Share web" });
}

// ENG-767 §19 TS-02 and 100.1. Faults: Share preparing anything before registering the exact folder, for a project
// other than the one registered, after the registration resolved a different folder (alias, parent), or after a
// refusal; a refusal or limit not saying what to do; the legacy org-wide project dialog instead of the picker.
describe("FolderShareButton", () => {
  it("registers the exact folder, reads its version and members, and opens the picker (unavailable without an authority)", async () => {
    const { collaboration, onRegistered } = renderButton();
    await openPicker();
    expect(collaboration.post).toHaveBeenCalledWith(PREFLIGHT, { kind: "project", resourceId: "proj_web", organizationId: "org_team" });
    expect(collaboration.get).toHaveBeenCalledWith(MEMBERS);
    expect(onRegistered).toHaveBeenCalledWith("proj_web");
    expect(screen.getByText("~/code/kiki-tools/web")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Ana" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Me" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Sharing is unavailable for this resource.");
    expect(collaboration.post).toHaveBeenCalledTimes(1);
  });

  // WS-11 46e099cc30: the picker's Cancel. Fault: Cancel leaving the popover open, or publishing anything.
  it("the picker's Cancel closes the popover", async () => {
    renderButton();
    await openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Share web" })).toBeNull());
    expect(screen.getByRole("button", { name: "Share folder" })).toHaveAttribute("aria-expanded", "false");
  });

  // Fault: a page-level Share request (sidebar row 'Share…') not starting the flow, or starting it again on re-render.
  it("a share request starts the flow without a click, once per request", async () => {
    const register = vi.fn(registered);
    const collaboration = api();
    const button = (shareRequest: number) => <FolderShareButton api={collaboration} runtimeId="rt_1" organization={ORG} ownerActorId="user_owner"
      computerName="Main computer" path="code/kiki-tools/web" folderName="web" register={register} shareRequest={shareRequest} />;
    const { rerender } = render(button(1));
    await screen.findByRole("heading", { name: "Share web" });
    rerender(button(1));
    await act(async () => {});
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("registers again on every Share, so a moved folder is caught before preparing", async () => {
    const register = vi.fn(registered);
    const { collaboration } = renderButton(register);
    await openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Share web" })).toBeNull());
    await openPicker();
    expect(register).toHaveBeenCalledTimes(2);
    expect(collaboration.post).toHaveBeenCalledTimes(2);
  });

  it("stops before preparing when the registered folder is not the selected one", async () => {
    const { collaboration, onRegistered } = renderButton(async () => ({ ok: true, path: "code/kiki-tools", projectId: "proj_parent" }));
    fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This folder resolved to a different location. Reopen it, then share again.");
    expect(collaboration.post).not.toHaveBeenCalled();
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it.each([
    ["folder_project_limit", "This computer already has as many folder projects as it allows. Remove one, then share again."],
    ["invalid_project_path", "This folder can't be shared. Your home folder, managed project folders and worktree folders stay private."],
    ["forbidden", "This account can't share folders on this computer. Switch to the computer's owner, then try again."],
    ["unavailable", "Couldn't prepare this folder for sharing. Check that its computer is online, then try again."],
  ])("a %s refusal says what to do and opens nothing", async (code, message) => {
    const { collaboration } = renderButton(async () => ({ ok: false, code }));
    fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(collaboration.post).not.toHaveBeenCalled();
  });

  it("a registration that throws (timeout, network) is reported as unavailable", async () => {
    const { collaboration } = renderButton(async () => { throw new DOMException("timed out", "TimeoutError"); });
    fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't prepare this folder for sharing.");
    expect(collaboration.post).not.toHaveBeenCalled();
  });

  it("a project already shared with another organization says so and opens no picker", async () => {
    const collaboration = api();
    collaboration.post.mockResolvedValueOnce({ eligible: false, reason: "organization_mismatch", resourceRevision: "1" } as never);
    renderButton(registered, { collaboration });
    fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This folder is shared with another organization. Select that organization to manage sharing. Access has not changed.");
    expect(screen.queryByRole("heading", { name: "Share web" })).toBeNull();
  });

  // WS-15's proposed grant-confirm port, on fixtures until it is mounted. Faults: preflight without the chosen audience,
  // the picker saying Shared before the reviewed confirmation publishes, publish without the reviewed token and
  // revisions, or Back publishing anything.
  it("with an authority: the chosen audience goes to preflight, the review shows in the same popover, and only its confirmation publishes", async () => {
    const folderAuthority = authority();
    renderButton(registered, { folderAuthority });
    await openPicker();
    fireEvent.click(screen.getByRole("checkbox", { name: "Ana" }));
    fireEvent.click(screen.getByRole("button", { name: PICKER_SHARE }));
    expect(await screen.findByRole("heading", { name: "Review before sharing" })).toBeInTheDocument();
    expect(folderAuthority.preflight).toHaveBeenCalledWith(
      { folderProjectId: "proj_web", organizationId: "org_team", audience: { kind: "members", members: [{ actorId: "user_ana", preset: "viewer" }] } },
      expect.any(AbortSignal),
    );
    expect(screen.getByText("README.md")).toBeInTheDocument();
    expect(screen.getByText("and 40 more")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Shared" })).toBeNull();
    expect(folderAuthority.publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and share" }));
    expect(await screen.findByRole("button", { name: "Shared" })).toBeInTheDocument();
    expect(folderAuthority.publish).toHaveBeenCalledWith(
      { folderProjectId: "proj_web", organizationId: "org_team", expectedRevisions: { scope: "0", resource: "1765400000000" }, confirmationToken: "c".repeat(64), clientRequestId: expect.any(String) },
      expect.any(AbortSignal),
    );
  });

  it("with an authority: Back from the review publishes nothing and returns to the picker", async () => {
    const folderAuthority = authority();
    renderButton(registered, { folderAuthority });
    await openPicker();
    fireEvent.click(screen.getByRole("checkbox", { name: "Ana" }));
    fireEvent.click(screen.getByRole("button", { name: PICKER_SHARE }));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Review before sharing" })).toBeNull());
    expect(screen.getByRole("heading", { name: "Share web" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Ana" })).toBeChecked();
    expect(folderAuthority.publish).not.toHaveBeenCalled();
  });
});

// WS-4's folder-target reply. Fault: a malformed or unsafe reply (absolute path, traversal, odd project id) treated as a
// registration, or a refusal's code lost.
describe("folderRegistrationFromResponse", () => {
  it("reads the canonical path and project id, and refuses anything else", () => {
    expect(folderRegistrationFromResponse(200, { path: "code/web", projectId: "proj_1", projectSlug: "folder-ab" })).toEqual({ ok: true, path: "code/web", projectId: "proj_1" });
    expect(folderRegistrationFromResponse(409, { error: { code: "folder_project_limit", message: "x" } })).toEqual({ ok: false, code: "folder_project_limit" });
    for (const body of [{ path: "/etc", projectId: "proj_1" }, { path: "code/../x", projectId: "proj_1" }, { path: "code", projectId: "../x" }, null, "nope"]) {
      expect(folderRegistrationFromResponse(200, body)).toEqual({ ok: false, code: "unavailable" });
    }
    expect(folderRegistrationFromResponse(500, { error: { code: "Postgres said no" } })).toEqual({ ok: false, code: "unavailable" });
  });
});
