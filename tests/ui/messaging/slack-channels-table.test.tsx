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
const page = (overrides: object = {}) => ({ channels: rows, nextCursor: null, canEdit: true, checkedAt: "2026-12-08T03:00:00.000Z", ...overrides });
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
function transport(get: () => unknown, put: (path: string, body: unknown) => unknown = () => ({ saved: true })): MessagingTransport {
  return { get: vi.fn(async () => get()), put: vi.fn(async (path: string, body: unknown) => put(path, body)), post: vi.fn(), delete: vi.fn(async () => undefined) };
}

stubPointerCapture();

describe("SlackChannelsTable (42.3)", () => {
  it("shows routes, grants and who can ask, with Not enabled and — for a disabled channel", async () => {
    render(<SlackChannelsTable client={createMessagingClient(transport(() => page()))} teamId="T123" />);
    await flush();
    expect(screen.getByText("# eng-help")).toBeTruthy();
    expect(screen.getByText("Project computer")).toBeTruthy();
    expect(screen.getByText("hubspot read")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Runs on for #general" }).textContent).toContain("Not enabled");
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });

  it("changes a route at once and offers keep mine / use theirs on a conflict", async () => {
    const t = transport(() => page(), () => { throw new MessagingRequestError(409); });
    render(<SlackChannelsTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    await choose("Runs on for #sales", "Not enabled");
    expect(screen.getByRole("combobox", { name: "Runs on for #sales" }).textContent).toContain("Not enabled");
    await flush();
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/channels/C200/route", { route: "disabled", baseRevision: 1, whoCanAsk: "members" });
    expect(screen.getByRole("alert").textContent).toContain("Changed elsewhere");
    expect(screen.getByRole("combobox", { name: "Runs on for #sales" }).textContent).toContain("Not enabled");
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    await flush();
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
  });
});
