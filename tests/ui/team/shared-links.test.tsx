// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShareLink } from "../../../packages/contracts/src/team-org.js";
import { registerShareLinkSource, shareLinkSources } from "../../../packages/ui/src/share/share-link-sources.js";
import { deriveSharedLinks } from "../../../packages/ui/src/share/shared-links-model.js";
import { createTeamClient } from "../../../packages/ui/src/team/team-client.js";
import { createInviteLinkShareSource } from "../../../packages/ui/src/team/invite-link-source.js";
import { SharedLinksSettings } from "../../../packages/ui/src/team/SharedLinksSettings.js";

afterEach(() => {
  cleanup();
  shareLinkSources.clear();
});

const NOW = Date.parse("2026-12-08T10:00:00.000Z");
const link = (id: string, hours: number | null, kind: ShareLink["kind"] = "preview"): ShareLink => ({
  kind, id, title: `Link ${id}`, access: "Sign-in required", expiresAt: hours === null ? null : new Date(NOW + hours * 3_600_000).toISOString(), views: 3,
});

describe("shared links model (18.14)", () => {
  it("sorts by expiry, counts what expires today, and keeps never-expiring links last", () => {
    const view = deriveSharedLinks([
      { sourceId: "chats", label: "Chats", status: "ok", links: [link("c", null, "chat"), link("a", 2)], hasMore: false },
      { sourceId: "previews", label: "Previews", status: "ok", links: [link("b", 0.5), link("d", 6 * 24)], hasMore: false },
    ], NOW);
    expect(view.rows.map((row) => [row.id, row.expiresLabel])).toEqual([["b", "in 30m"], ["a", "in 2h"], ["d", "in 6d"], ["c", "never"]]);
    expect(view.header).toBe("4 links · 2 expire today");
  });

  it("says 'No shared links yet' only when every source answered with nothing", () => {
    expect(deriveSharedLinks([{ sourceId: "x", label: "X", status: "ok", links: [], hasMore: false }], NOW).empty).toBe(true);
    const partial = deriveSharedLinks([{ sourceId: "x", label: "Chats", status: "unavailable" }], NOW);
    expect(partial.empty).toBe(false);
    expect(partial.unavailable).toEqual(["Chats"]);
  });
});

describe("Settings › Shared links page", () => {
  const defaultsClient = createTeamClient(async (method, path, body) => path === "/api/share-links/defaults"
    ? { status: 200, body: method === "PUT" ? { ...(body as object), revision: 1 } : { expiry: "24h", requireSignIn: true, revision: 0 } }
    : { status: 500, body: {} });

  it("lists links from working sources, marks only the failing source unavailable, and revokes in one click", async () => {
    const revoke = vi.fn(async () => undefined);
    registerShareLinkSource({ id: "previews", kind: "preview", label: "Previews", list: async () => ({ links: [link("p1", 2)] }), revoke });
    registerShareLinkSource({ id: "chats", kind: "chat", label: "Chats", list: async () => { throw new Error("gateway down"); }, revoke: vi.fn() });
    render(<SharedLinksSettings client={defaultsClient} />);
    expect(await screen.findByText("Link p1")).toBeTruthy();
    expect(screen.getByText(/Chats: Unavailable/)).toBeTruthy();
    expect(await screen.findByText("24 hours")).toBeTruthy();
    fireEvent.click(screen.getByText("Revoke"));
    expect(revoke).toHaveBeenCalledWith("p1");
    await waitFor(() => expect(screen.queryByText("Link p1")).toBeNull());
  });

  it("puts a link back with a message when revoke fails", async () => {
    registerShareLinkSource({ id: "previews", kind: "preview", label: "Previews", list: async () => ({ links: [link("p1", 2)] }), revoke: async () => { throw new Error("nope"); } });
    render(<SharedLinksSettings client={defaultsClient} />);
    fireEvent.click(await screen.findByText("Revoke"));
    expect(await screen.findByText(/Couldn't revoke that link/)).toBeTruthy();
    expect(screen.getByText("Link p1")).toBeTruthy();
  });
});

describe("team invite links as a share link source", () => {
  it("lists only active links and treats a member's 403 as no links", async () => {
    const org = "org_2links0000000000000000001";
    const client = createTeamClient(async () => ({ status: 200, body: { invites: [
      { kind: "link", inviteId: "00000000-0000-4000-8000-000000000001", label: "Link no-7Hq2", uses: 3, maxUses: 25, waitingForApproval: 0, requireApproval: true, role: "org:member", groupIds: [], status: "pending", createdAt: "2026-12-08T00:00:00.000Z", expiresAt: "2026-12-15T00:00:00.000Z", revision: 1 },
      { kind: "link", inviteId: "00000000-0000-4000-8000-000000000002", label: "Link no-AAAA", uses: 0, maxUses: 1, waitingForApproval: 0, requireApproval: false, role: "org:member", groupIds: [], status: "revoked", createdAt: "2026-12-08T00:00:00.000Z", expiresAt: "2026-12-15T00:00:00.000Z", revision: 2 },
    ] } }));
    const source = createInviteLinkShareSource({ client, getOrganizationId: () => org });
    const page = await source.list({ signal: new AbortController().signal });
    expect(page.links.map((entry) => [entry.title, entry.access])).toEqual([["Link no-7Hq2", "Admin approves joins"]]);
    const forbidden = createInviteLinkShareSource({ client: createTeamClient(async () => ({ status: 403, body: {} })), getOrganizationId: () => org });
    expect(await forbidden.list({ signal: new AbortController().signal })).toEqual({ links: [] });
  });
});
