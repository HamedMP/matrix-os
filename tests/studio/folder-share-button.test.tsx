// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderShareButton, folderRegistrationFromResponse, type FolderRegistration } from "../../packages/ui/src/studio/folder-page/FolderShareButton.js";

afterEach(cleanup);

const PREFLIGHT = "/api/collaboration/runtimes/rt_1/scopes/preflight";

function api() {
  // An ineligible preflight ends the flow right after it, so the test sees exactly which project it was opened for.
  const post = vi.fn(async (_path: string, _body: unknown) => ({ eligible: false, reason: "unsupported", resourceRevision: "1" }));
  return { baseUrl: "https://platform.test", get: vi.fn(), post, delete: vi.fn() };
}

function renderButton(register: () => Promise<FolderRegistration>, collaboration = api(), onRegistered = vi.fn()) {
  render(<FolderShareButton api={collaboration} runtimeId="rt_1" organizationId="org_team" organizationName="Team"
    path="code/kiki-tools/web" folderName="web" register={register} onRegistered={onRegistered} />);
  return { collaboration, onRegistered };
}

// ENG-767 §19 TS-02. Faults: Share opening scope preflight without registering the exact folder first, for a project
// other than the one registered, after the registration resolved a different folder (alias, parent), or after a
// refusal; a refusal or limit not saying what to do.
describe("FolderShareButton", () => {
  it("registers the exact folder, then opens the project share for the returned project", async () => {
    const register = vi.fn(async (): Promise<FolderRegistration> => ({ ok: true, path: "code/kiki-tools/web", projectId: "proj_web" }));
    const { collaboration, onRegistered } = renderButton(register);
    fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
    await waitFor(() => expect(collaboration.post).toHaveBeenCalledWith(PREFLIGHT, { kind: "project", resourceId: "proj_web", organizationId: "org_team" }));
    expect(register).toHaveBeenCalledTimes(1);
    expect(onRegistered).toHaveBeenCalledWith("proj_web");
  });

  // Fault: a page-level Share request (sidebar row 'Share…') not starting the flow, or starting it again on re-render.
  it("a share request starts the flow without a click, once per request", async () => {
    const register = vi.fn(async (): Promise<FolderRegistration> => ({ ok: true, path: "code/kiki-tools/web", projectId: "proj_web" }));
    const collaboration = api();
    const button = (shareRequest: number) => <FolderShareButton api={collaboration} runtimeId="rt_1" organizationId="org_team"
      path="code/kiki-tools/web" folderName="web" register={register} shareRequest={shareRequest} />;
    const { rerender } = render(button(1));
    await waitFor(() => expect(collaboration.post).toHaveBeenCalledTimes(1));
    rerender(button(1));
    await act(async () => {});
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("registers again on every Share, so a moved folder is caught before preflight", async () => {
    const register = vi.fn(async (): Promise<FolderRegistration> => ({ ok: true, path: "code/kiki-tools/web", projectId: "proj_web" }));
    const { collaboration } = renderButton(register);
    fireEvent.click(screen.getByRole("button", { name: "Share folder" }));
    await waitFor(() => expect(collaboration.post).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Share folder" }));
    await waitFor(() => expect(collaboration.post).toHaveBeenCalledTimes(2));
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("stops before preflight when the registered folder is not the selected one", async () => {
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
