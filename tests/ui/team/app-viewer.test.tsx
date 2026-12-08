// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";
import { useAppViewer } from "../../../packages/ui/src/team/useAppViewer.js";
import { ViewerCard } from "../../../packages/ui/src/team/ViewerCard.js";

afterEach(cleanup);

const scopeId = "66666666-6666-4666-8666-666666666666";
const base = { scopeId, appName: "Expense approvals", sharedBy: "Maya Chen", organizationName: "Northwind" };
const asking = { state: "request", ...base };
const open = { state: "open", ...base, level: "Can use", openPath: `/shared/app/${scopeId}` };

/** The page as each renderer mounts it: the shared hook feeding the shared card. */
function Page({ transport, onOpen }: { transport: TeamTransport; onOpen(path: string): void }) {
  const [client] = React.useState(() => createTeamClient(transport));
  const { viewer, request } = useAppViewer(client, scopeId);
  return <ViewerCard viewer={viewer} onOpen={onOpen} onRequest={request} />;
}

function server(input: { viewers: unknown[]; create: { status: number; body: unknown } }) {
  const calls: string[] = [];
  const transport: TeamTransport = async (method, path) => {
    calls.push(`${method} ${path}`);
    if (method === "GET" && path.endsWith("/viewer")) return { status: 200, body: input.viewers.length > 1 ? input.viewers.shift() : input.viewers[0] };
    if (method === "POST" && path.endsWith("/access-requests")) return input.create;
    return { status: 500, body: { error: "unhandled" } };
  };
  return { transport, calls };
}

describe("app viewer page (L9.2): asking for an app that is already shared again", () => {
  it("shows Open instead of a failure when the server answers that the member already has access", async () => {
    // The owner turned sharing back on after the card loaded, so the request is refused with 409.
    const { transport, calls } = server({ viewers: [asking, open], create: { status: 409, body: { error: "You already have access" } } });
    const onOpen = vi.fn();
    render(<Page transport={transport} onOpen={onOpen} />);
    fireEvent.click(await screen.findByText("Request access"));
    fireEvent.click(await screen.findByText("Open"));
    expect(onOpen).toHaveBeenCalledWith(`/shared/app/${scopeId}`);
    expect(screen.queryByText("Couldn't send the request. Try again.")).toBeNull();
    expect(screen.queryByText("Request access")).toBeNull();
    expect(calls.filter((call) => call.endsWith("/viewer"))).toHaveLength(2);
  });

  it("keeps the request form with its failure line for any other refusal, without reading the card again", async () => {
    const { transport, calls } = server({ viewers: [asking], create: { status: 409, body: { error: "Too many pending requests" } } });
    render(<Page transport={transport} onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByText("Request access"));
    expect(await screen.findByText("Couldn't send the request. Try again.")).toBeTruthy();
    expect(screen.queryByText("Open")).toBeNull();
    expect(calls.filter((call) => call.endsWith("/viewer"))).toHaveLength(1);
  });

  it("says the request was sent when the server stores it", async () => {
    const stored = {
      requestId: "77777777-7777-4777-8777-777777777777", scopeId, requester: { actorId: "user_leo", displayName: "Leo Park" },
      requestedLevel: "use", grantableLevel: "use", state: "pending", createdAt: "2026-12-08T02:00:00.000Z", expiresAt: "2026-12-22T02:00:00.000Z", revision: 1,
    };
    const { transport } = server({ viewers: [asking], create: { status: 201, body: stored } });
    render(<Page transport={transport} onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByText("Request access"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Request sent/));
  });

  it("says the card could not load when the first read fails", async () => {
    const transport: TeamTransport = async () => ({ status: 503, body: { error: "Organizations unavailable" } });
    render(<Page transport={transport} onOpen={vi.fn()} />);
    expect(await screen.findByText("Couldn't load this app")).toBeTruthy();
  });
});
