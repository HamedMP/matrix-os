// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRabbitTemplateLinks } from "../../../packages/client/src/account/rabbit-template-links.js";
import type { ShareLink } from "../../../packages/contracts/src/team-org.js";
import { registerShareLinkSource, shareLinkSources, type ShareLinkSource } from "../../../packages/ui/src/share/share-link-sources.js";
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

  it("hides completed rows while a replacement with the same source ID loads", async () => {
    const newPage = Promise.withResolvers<{ links: ShareLink[] }>();
    const oldRevoke = vi.fn(async () => undefined);
    const newRevoke = vi.fn(async () => undefined);
    const removeOld = registerShareLinkSource({
      id: "growth-run-pages", kind: "run_page", label: "Run pages",
      list: async () => ({ links: [link("private-old", null, "run_page")] }), revoke: oldRevoke,
    });
    render(<SharedLinksSettings client={defaultsClient} />);
    expect(await screen.findByText("Link private-old")).toBeTruthy();

    act(() => {
      removeOld();
      registerShareLinkSource({ id: "growth-run-pages", kind: "run_page", label: "Run pages", list: () => newPage.promise, revoke: newRevoke });
    });
    expect(screen.queryByText("Link private-old")).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(newRevoke).not.toHaveBeenCalled();

    await act(async () => { newPage.resolve({ links: [link("private-new", null, "run_page")] }); });
    expect(screen.getByText("Link private-new")).toBeTruthy();
    expect(screen.queryByText("Link private-old")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(newRevoke).toHaveBeenCalledWith("private-new");
    expect(oldRevoke).not.toHaveBeenCalled();
  });

  it("clears removed rows and ignores an earlier revoke failure on a reused link ID", async () => {
    const oldRevoke = Promise.withResolvers<void>();
    const removeOld = registerShareLinkSource({
      id: "growth-run-pages", kind: "run_page", label: "Run pages", flag: "studio_v2_growth",
      list: async () => ({ links: [link("reused", null, "run_page"), link("old-only", null, "run_page")] }),
      revoke: () => oldRevoke.promise,
    });
    const view = render(<SharedLinksSettings client={defaultsClient} isFlagOn={() => true} />);
    const oldRow = (await screen.findByText("Link reused")).closest("tr")!;
    fireEvent.click(oldRow.querySelector("button")!);
    expect(screen.getByText("Link old-only")).toBeTruthy();

    view.rerender(<SharedLinksSettings client={defaultsClient} isFlagOn={() => false} />);
    expect(screen.queryByText("Link old-only")).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    expect(await screen.findByText("No shared links yet")).toBeTruthy();

    act(() => {
      removeOld();
      registerShareLinkSource({
        id: "growth-run-pages", kind: "run_page", label: "Run pages",
        list: async () => ({ links: [{ ...link("reused", null, "run_page"), title: "Replacement link" }] }),
        revoke: vi.fn(),
      });
    });
    expect(await screen.findByText("Replacement link")).toBeTruthy();
    await act(async () => { oldRevoke.reject(new Error("old scope closed")); });
    expect(screen.queryByText(/Couldn't revoke that link/)).toBeNull();
    expect(screen.getByText("Replacement link")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Revoke" })).toHaveLength(1);
  });

  it("opens the next Store page and revokes a Rabbit template past the first page", async () => {
    const path = "https://app.example.test/api/store/v2/rabbit-templates/links";
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (init?.method === "DELETE" && url === `${path}/second`) return new Response(null, { status: 204 });
      if (url === `${path}?limit=25&cursor=first`) {
        return Response.json({ links: [{ ...link("second", null, "rabbit_template"), access: "Team", views: null }] });
      }
      if (url === `${path}?limit=25`) {
        return Response.json({ links: [{ ...link("first", null, "rabbit_template"), access: "Public", views: null }], nextCursor: "first" });
      }
      throw new Error("Unexpected request");
    });
    const ownerSource: ShareLinkSource = {
      id: "rabbit-templates", label: "Rabbit templates", kind: "rabbit_template",
      ...createRabbitTemplateLinks({
        origin: "https://app.example.test", fetchImpl,
        session: { isCurrent: () => true, token: async () => "clerk-session" },
      }),
    };
    render(<SharedLinksSettings client={defaultsClient} ownerSource={ownerSource} />);
    expect(await screen.findByText("Link first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.queryByText("Link first")).toBeNull();
    expect(await screen.findByText("Link second")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(fetchImpl).toHaveBeenLastCalledWith(`${path}/second`, expect.objectContaining({ method: "DELETE" })));
    fireEvent.click(screen.getByRole("button", { name: "First page" }));
    expect(await screen.findByText("Link first")).toBeTruthy();
  });

  it("keeps a failed revoke visible when the owner tries to leave its page while pending", async () => {
    const revokeResult = Promise.withResolvers<void>();
    const ownerSource: ShareLinkSource = {
      id: "rabbit-templates", label: "Rabbit templates", kind: "rabbit_template",
      list: async ({ cursor }) => cursor
        ? { links: [link("second", null, "rabbit_template")] }
        : { links: [link("first", null, "rabbit_template")], nextCursor: "first" },
      revoke: () => revokeResult.promise,
    };
    render(<SharedLinksSettings client={defaultsClient} ownerSource={ownerSource} />);
    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    const firstPage = screen.getByRole<HTMLButtonElement>("button", { name: "First page" });
    expect(firstPage.disabled).toBe(true);
    fireEvent.click(firstPage);
    expect(screen.queryByText("Link first")).toBeNull();

    await act(async () => { revokeResult.reject(new Error("The owner runtime refused revoke")); });
    expect(screen.getByText(/Couldn't revoke that link/)).toBeTruthy();
    expect(screen.getByText("Link second")).toBeTruthy();
    expect(firstPage.disabled).toBe(false);
  });

  it("displays and revokes an owner-local source, clearing its rows immediately on session change", async () => {
    const oldRevoke = vi.fn(async () => undefined);
    const newRevoke = vi.fn(async () => undefined);
    const source = (name: string, revoke: ShareLinkSource["revoke"]): ShareLinkSource => ({
      id: "rabbit-templates", label: "Rabbit templates", kind: "rabbit_template",
      list: async () => ({ links: [link(name, null, "rabbit_template")] }), revoke,
    });
    const view = render(<SharedLinksSettings client={defaultsClient} ownerSource={source("private-first", oldRevoke)} />);
    expect(await screen.findByText("Link private-first")).toBeTruthy();
    expect(shareLinkSources.get("rabbit-templates")).toBeUndefined();

    view.rerender(<SharedLinksSettings client={defaultsClient} ownerSource={source("private-second", newRevoke)} />);
    expect(screen.queryByText("Link private-first")).toBeNull();
    expect(await screen.findByText("Link private-second")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(newRevoke).toHaveBeenCalledWith("private-second");
    expect(oldRevoke).not.toHaveBeenCalled();
  });

  it("ignores a failed list after its source is removed", async () => {
    const oldPage = Promise.withResolvers<{ links: ShareLink[] }>();
    const oldList = vi.fn((_options: { signal: AbortSignal }) => oldPage.promise);
    const removeOld = registerShareLinkSource({ id: "growth-run-pages", kind: "run_page", label: "Old runs", list: oldList, revoke: vi.fn() });
    render(<SharedLinksSettings client={defaultsClient} />);
    await waitFor(() => expect(oldList).toHaveBeenCalledOnce());
    act(() => { removeOld(); });
    expect(oldList.mock.calls[0]?.[0].signal.aborted).toBe(true);
    expect(await screen.findByText("No shared links yet")).toBeTruthy();
    await act(async () => { oldPage.reject(new Error("old scope closed")); });
    expect(screen.queryByText(/Old runs: Unavailable/)).toBeNull();
    expect(screen.getByText("No shared links yet")).toBeTruthy();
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
