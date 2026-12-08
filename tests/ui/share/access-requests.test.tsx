// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessRequest } from "@matrix-os/contracts";
import { RequestsBanner } from "../../../packages/ui/src/share/RequestsBanner";
import { ViewerCard } from "../../../packages/ui/src/team/ViewerCard.js";

afterEach(cleanup);

const scopeId = "66666666-6666-4666-8666-666666666666";
const request: AccessRequest = {
  requestId: "77777777-7777-4777-8777-777777777777", scopeId,
  requester: { actorId: "user_leo", displayName: "Leo Park" }, requestedLevel: "edit", grantableLevel: "use",
  message: "I review the finance approvals each Friday.", state: "pending",
  createdAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), revision: 1,
};

describe("viewer card (L9.2, L9.4)", () => {
  it("opens a shared app through the existing launch path", () => {
    const onOpen = vi.fn();
    render(<ViewerCard viewer={{ state: "open", scopeId, appName: "Expense approvals", sharedBy: "Maya Chen", organizationName: "Northwind", level: "Can use", openPath: `/shared/app/${scopeId}` }} onOpen={onOpen} onRequest={vi.fn()} />);
    expect(screen.getByText("Maya Chen shared this with Northwind.")).toBeTruthy();
    fireEvent.click(screen.getByText("Open"));
    expect(onOpen).toHaveBeenCalledWith(`/shared/app/${scopeId}`);
  });

  it("shows View only for a read-only share, and no level at all while none is published", () => {
    const open = { state: "open" as const, scopeId, appName: "Expense approvals", sharedBy: "Maya Chen", organizationName: "Northwind", openPath: `/shared/app/${scopeId}` };
    const view = render(<ViewerCard viewer={{ ...open, level: "View only" }} onOpen={vi.fn()} onRequest={vi.fn()} />);
    expect(screen.getByText("Your access: View only")).toBeTruthy();
    view.rerender(<ViewerCard viewer={open} onOpen={vi.fn()} onRequest={vi.fn()} />);
    expect(document.body.textContent).not.toMatch(/Your access|Can use/);
    expect(screen.getByText("Open")).toBeTruthy();
  });

  it("tells a requester whose request was allowed that access waits for sharing to come back on", () => {
    render(<ViewerCard viewer={{
      state: "request", scopeId, appName: "Expense approvals", sharedBy: "Maya Chen", organizationName: "Northwind",
      pendingRequest: { requestId: request.requestId, createdAt: request.createdAt, state: "approving" },
    }} onOpen={vi.fn()} onRequest={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("Maya Chen allowed your request. You can open it as soon as sharing with Northwind is back on.");
    expect(document.body.textContent).not.toMatch(/hasn't answered/);
    expect(screen.queryByText("Request access")).toBeNull();
  });

  it("names nothing for a viewer without access", () => {
    render(<ViewerCard viewer={{ state: "no_access" }} onOpen={vi.fn()} onRequest={vi.fn()} />);
    expect(screen.getByText("You don't have access to this app")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Northwind|Expense/);
  });

  it("after removal, says who removed access and that exports stay, then requests it again", async () => {
    const onRequest = vi.fn(async () => true);
    render(<ViewerCard viewer={{ state: "request", scopeId, appName: "Expense approvals", sharedBy: "Maya Chen", organizationName: "Northwind", removed: { by: "Maya Chen", at: "2026-12-08T03:00:00.000Z" } }} onOpen={vi.fn()} onRequest={onRequest} />);
    expect(screen.getByText("Access removed")).toBeTruthy();
    expect(screen.getByText("Anything you exported stays yours.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Note to the owner"), { target: { value: "Need it back" } });
    fireEvent.click(screen.getByText("Request access"));
    await waitFor(() => expect(onRequest).toHaveBeenCalledWith("Need it back"));
    expect(await screen.findByText(/Request sent/)).toBeTruthy();
  });
});

describe("request banner in the share dialog (L9.3, creator-hosted)", () => {
  it("offers only Can use for a higher request, turns the org audience on, and records the approval", async () => {
    const source = { listMine: vi.fn(async () => [request]), decide: vi.fn(async () => ({ ...request, state: "approved" as const, revision: 2 })) };
    const enable = vi.fn();
    render(<RequestsBanner source={source} appId="expenses" organizationName="Northwind" orgShared={false} enableOrgShare={enable} />);
    expect(await screen.findByText("Leo Park asks to edit")).toBeTruthy();
    expect(screen.getByText("Allowing shares it with everyone in Northwind.")).toBeTruthy();
    expect(screen.queryByText("Allow edit")).toBeNull();
    fireEvent.click(screen.getByText("Allow use only"));
    expect(enable).toHaveBeenCalledOnce();
    await waitFor(() => expect(source.decide).toHaveBeenCalledWith(request.requestId, { decision: "approve", revision: 1, confirmOrgWide: true }));
    await waitFor(() => expect(screen.queryByTestId("share-requests")).toBeNull());
  });

  it("keeps an approval that is still waiting for the org share and tells the owner to turn sharing on", async () => {
    const approving = { ...request, state: "approving" as const, revision: 2 };
    const source = {
      listMine: vi.fn(async () => [request]),
      decide: vi.fn(async (_id: string, input: { decision: "approve" | "deny" }) => (input.decision === "approve" ? approving : { ...request, state: "denied" as const, revision: 3 })),
    };
    render(<RequestsBanner source={source} appId="expenses" organizationName="Northwind" orgShared={false} enableOrgShare={vi.fn()} />);
    fireEvent.click(await screen.findByText("Allow use only"));
    expect(await screen.findByText("Allowed, but not shared yet. Turn on sharing with Northwind below to give access.")).toBeTruthy();
    // Nobody has access yet, so the request is still listed; it cannot be allowed twice, only denied.
    expect(screen.getByText("Leo Park asks to edit")).toBeTruthy();
    expect(screen.queryByText("Allow use only")).toBeNull();
    fireEvent.click(screen.getByText("Deny"));
    await waitFor(() => expect(source.decide).toHaveBeenLastCalledWith(request.requestId, { decision: "deny", revision: 2 }));
    await waitFor(() => expect(screen.queryByTestId("share-requests")).toBeNull());
  });

  it("shows an approval in flight when the dialog opens, and reads again once the org share is on", async () => {
    const approving = { ...request, state: "approving" as const, revision: 2 };
    const listMine = vi.fn(async () => [approving]);
    const source = { listMine, decide: vi.fn() };
    const view = render(<RequestsBanner source={source} appId="expenses" organizationName="Northwind" orgShared={false} enableOrgShare={vi.fn()} />);
    expect(await screen.findByText("Allowed, but not shared yet. Turn on sharing with Northwind below to give access.")).toBeTruthy();
    // The share comes on: the platform settles the approval on the next read, and the request is gone.
    listMine.mockResolvedValue([]);
    view.rerender(<RequestsBanner source={source} appId="expenses" organizationName="Northwind" orgShared enableOrgShare={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId("share-requests")).toBeNull());
    expect(listMine).toHaveBeenCalledTimes(2);
  });

  it("sends a denial without the org-wide confirmation", async () => {
    const source = { listMine: vi.fn(async () => [request]), decide: vi.fn(async () => ({ ...request, state: "denied" as const, revision: 2 })) };
    render(<RequestsBanner source={source} appId="expenses" organizationName="Northwind" orgShared enableOrgShare={vi.fn()} />);
    fireEvent.click(await screen.findByText("Deny"));
    await waitFor(() => expect(source.decide).toHaveBeenCalledWith(request.requestId, { decision: "deny", revision: 1 }));
  });

  it("keeps the request and says it changed elsewhere when someone else decided first", async () => {
    const source = { listMine: vi.fn(async () => [request]), decide: vi.fn(async () => { throw new Error("conflict"); }) };
    render(<RequestsBanner source={source} appId="expenses" organizationName="Northwind" orgShared enableOrgShare={vi.fn()} />);
    fireEvent.click(await screen.findByText("Deny"));
    expect(await screen.findByText("Changed elsewhere · Review")).toBeTruthy();
  });

  it("renders nothing with no pending requests (never an empty 'requests' header)", async () => {
    const source = { listMine: vi.fn(async () => []), decide: vi.fn() };
    const { container } = render(<RequestsBanner source={source} appId="expenses" organizationName={null} orgShared={false} />);
    await waitFor(() => expect(source.listMine).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });
});

describe("viewer card for the owner of a share that is off", () => {
  it("points the owner to their Desktop instead of a dead Open link", () => {
    render(<ViewerCard viewer={{ state: "owner", scopeId, appName: "Expense approvals", organizationName: "Northwind" }} onOpen={vi.fn()} onRequest={vi.fn()} />);
    expect(screen.getByText(/This is your app/)).toBeTruthy();
    expect(screen.queryByText("Open")).toBeNull();
  });
});
