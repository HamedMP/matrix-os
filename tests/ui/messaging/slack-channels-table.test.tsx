// @vitest-environment jsdom
/**
 * Spec 2795 B3, Figma 42.3. Outcomes: rows show what each channel runs on, its grants and who can ask;
 * a disabled channel shows "Not enabled" and "—"; an admin's route change paints at once and a conflict
 * offers keep mine / use theirs; members read only; an empty table never claims success.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SLACK_CHANNELS_EMPTY } from "@matrix-os/contracts";
import { SlackChannelsTable } from "../../../packages/ui/src/messaging/slack/SlackChannelsTable";
import { createMessagingClient, MessagingRequestError, type MessagingTransport } from "../../../packages/ui/src/messaging/messaging-client";
import { choose, stubPointerCapture } from "./select-helper";

afterEach(cleanup);
const rows = [
  { channelId: "C100", name: "eng-help", isPrivate: false, route: "project", whoCanAsk: "members", grants: [], revision: 0 },
  { channelId: "C200", name: "sales", isPrivate: false, route: "org_agent", whoCanAsk: "members", grants: [{ grantId: "hubspot", access: "read" }], revision: 1 },
  { channelId: "C300", name: "general", isPrivate: false, route: "disabled", whoCanAsk: "members", grants: [], revision: 1 },
];
const page = (overrides: object = {}) => ({ channels: rows, nextCursor: null, canEdit: true, generation: 4, checkedAt: "2026-12-08T03:00:00.000Z", ...overrides });
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
function transport(get: () => unknown, put: (path: string, body: unknown) => unknown = () => ({ saved: true })): MessagingTransport {
  return { get: vi.fn(async () => get()), put: vi.fn(async (path: string, body: unknown) => put(path, body)), post: vi.fn(), delete: vi.fn(async () => undefined) };
}

stubPointerCapture();

describe("SlackChannelsTable (42.3)", () => {
  it("binds a project only after the admin approves replies in the named channel", async () => {
    const project = { value: "11111111-1111-4111-8111-111111111111", label: "Launch" };
    const t = transport(() => page({ channels: [{ ...rows[2], route: "unbound" }] }), () => ({ connected: true, revision: 2 }));
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123"
      loadProjects={async () => [project]} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Bind project to #general" }));
    await flush();
    expect(t.put).not.toHaveBeenCalled();
    await choose("Project for #general", "Launch");
    fireEvent.click(screen.getByRole("button", { name: "Bind and allow replies" }));
    await flush();
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/channels/C300", {
      scopeId: project.value, approvedOutput: true, baseRevision: 1, generation: 4,
    });
    expect(screen.getByRole("combobox", { name: "Runs on for #general" }).textContent).toBe("Project computer");
  });

  it("shows routes, grants and who can ask, with Not enabled and — for a disabled channel", async () => {
    render(<SlackChannelsTable client={createMessagingClient(transport(() => page()))} teamId="T123" />);
    await flush();
    expect(screen.getByText("# eng-help")).toBeTruthy();
    expect(screen.getByText("Project computer")).toBeTruthy();
    expect(screen.getByText("hubspot read")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Runs on for #general" }).textContent).toContain("Not enabled");
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });

  it("never offers the unbuilt org agent computer for a channel that does not already have it (Codex run 2 P1-4)", async () => {
    render(<SlackChannelsTable client={createMessagingClient(transport(() => page()))} teamId="T123" />);
    await flush();
    fireEvent.pointerDown(screen.getByRole("combobox", { name: "Runs on for #general" }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    await screen.findByRole("option", { name: "Not bound" });
    expect(screen.queryByRole("option", { name: /Org agent computer/ })).toBeNull();
  });

  it("offers the existing project computer when re-enabling a paused channel after reload", async () => {
    const t = transport(() => page({ channels: [{ ...rows[2], projectBound: true }] }));
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    await choose("Runs on for #general", "Project computer");
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/channels/C300/route", { route: "unbound", baseRevision: 1, generation: 4, whoCanAsk: "members" });
    expect(screen.getByRole("combobox", { name: "Runs on for #general" }).textContent).toBe("Project computer");
  });

  it("changes a route at once and offers keep mine / use theirs on a conflict", async () => {
    const t = transport(() => page(), () => { throw new MessagingRequestError(409); });
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    await choose("Runs on for #sales", "Not enabled");
    expect(screen.getByRole("combobox", { name: "Runs on for #sales" }).textContent).toContain("Not enabled");
    await flush();
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/channels/C200/route", { route: "disabled", baseRevision: 1, generation: 4, whoCanAsk: "members" });
    expect(screen.getByRole("alert").textContent).toContain("Changed elsewhere");
    expect(screen.getByRole("combobox", { name: "Runs on for #sales" }).textContent).toContain("Not enabled");
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    await flush();
    expect(screen.getByRole("combobox", { name: "Runs on for #sales" }).textContent).toContain("Org agent computer");
  });

  it("reloads a replacement installation before allowing another edit after a conflict", async () => {
    let current = page();
    const t = transport(() => current, () => { throw new MessagingRequestError(409); });
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    current = page({ generation: 5 });
    await choose("Runs on for #sales", "Not enabled");
    fireEvent.click(await screen.findByRole("button", { name: "Keep mine" }));
    await flush();
    expect(t.put).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("combobox", { name: "Runs on for #sales" }).textContent).toContain("Org agent computer");
  });

  it("lets members read only, and shows the invite hint when Matrix is in no channel", async () => {
    const { unmount } = render(<SlackChannelsTable client={createMessagingClient(transport(() => page({ canEdit: false })))} teamId="T123" />);
    await flush();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
    unmount();
    render(<SlackChannelsTable client={createMessagingClient(transport(() => page({ channels: [] })))} teamId="T123" />);
    await flush();
    expect(screen.getByText(SLACK_CHANNELS_EMPTY)).toBeTruthy();
  });

  it("removes a grant only after the server confirms", async () => {
    let release!: () => void;
    const t = transport(() => page());
    t.delete = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Remove hubspot from #sales" }));
    expect(screen.getByText("hubspot read")).toBeTruthy();
    await act(async () => { release(); });
    expect(screen.queryByText("hubspot read")).toBeNull();
    expect(t.delete).toHaveBeenCalledWith("/api/slack/workspaces/T123/channels/C200/grants/hubspot?baseRevision=1&generation=4");
  });

  // Codex P1-11: every grant write carries the channel revision this table holds.
  it("sends the revision it holds with each grant change and moves to the new one", async () => {
    const t = transport(() => page(), () => ({ saved: true, revision: 2 }));
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    const input = screen.getByRole("textbox", { name: "Add a read grant to #sales" });
    fireEvent.change(input, { target: { value: "linear" } });
    fireEvent.submit(input.closest("form")!);
    await flush();
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/channels/C200/grants/linear", { access: "read", baseRevision: 1, generation: 4 });
    expect(screen.getByText("linear read")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove hubspot from #sales" }));
    await flush();
    expect(t.delete).toHaveBeenCalledWith("/api/slack/workspaces/T123/channels/C200/grants/hubspot?baseRevision=2&generation=4");
  });

  it("shows the latest grants instead of overwriting them when a grant changed elsewhere", async () => {
    let current = page();
    const t = transport(() => current, () => { throw new MessagingRequestError(409); });
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    current = page({ channels: rows.map((row) => row.channelId === "C200" ? { ...row, grants: [{ grantId: "notion", access: "read" }], revision: 2 } : row) });
    const input = screen.getByRole("textbox", { name: "Add a read grant to #sales" });
    fireEvent.change(input, { target: { value: "linear" } });
    fireEvent.submit(input.closest("form")!);
    await flush();
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Changed elsewhere");
    expect(screen.getByText("notion read")).toBeTruthy();
    expect(screen.queryByText("linear read")).toBeNull();
    expect(screen.queryByText("hubspot read")).toBeNull();
  });
});
