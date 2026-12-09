// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SiteRecord } from "@matrix-os/contracts";
import {
  configureShareAudienceLayout,
  deriveShareAudience,
  openShareDialog,
  SharePanel,
  useShareController,
  useShareDialogRequests,
  type ShareSiteClient,
} from "../../../packages/ui/src/share/index";

afterEach(() => {
  cleanup();
  configureShareAudienceLayout(() => false);
});

const SITE_ID = "11111111-1111-4111-8111-111111111111";
const published: SiteRecord = {
  id: SITE_ID, appSlug: "expenses", title: "Expense approvals", description: "", slug: null,
  url: `https://matrix.page/${SITE_ID}`, revision: 3, status: "published", accessMode: "public",
  activeVersion: "22222222-2222-4222-8222-222222222222", versions: [], config: { data: {}, forms: [] },
};

function client(initial: SiteRecord | null = null) {
  let stored = initial;
  const save = (site: SiteRecord) => { stored = site; return site; };
  return {
    get: vi.fn(async () => stored),
    deploy: vi.fn(async (_app: string, metadata: { accessMode?: string; slug?: string | null }) => save({ ...published, revision: 1, slug: metadata.slug ?? null })),
    update: vi.fn(async (_app: string, metadata: { baseRevision?: number; slug?: string | null }) => save({ ...published, revision: (metadata.baseRevision ?? 0) + 1, slug: metadata.slug ?? null })),
    unpublish: vi.fn(async (_app: string, revision: number) => save({ ...published, revision: revision + 1, status: "unpublished" })),
    getConfig: vi.fn(async () => ({ data: {}, forms: [] })),
    slugAvailability: vi.fn(async () => ({ status: "available" as const, suggestions: [] })),
  } as unknown as ShareSiteClient & Record<string, ReturnType<typeof vi.fn>>;
}

function Host({ api, organization }: { api: ShareSiteClient; organization: { shared: boolean; readiness: "ready" | "blocked" | null } | null }) {
  const share = useShareController({ appSlug: "expenses", appName: "Expense approvals", client: api, emailInvites: null, allowNewSharing: true });
  return <SharePanel share={share} appSlug="expenses" appName="Expense approvals" client={api} ownerInitial="A" onClose={vi.fn()}
    organization={organization ? { ...organization, content: <p>Northwind org card</p> } : null} />;
}

describe("share audience model (L9.1, creator-hosted)", () => {
  const base = { pageMode: "none" as const, siteUrl: null, orgShared: false, readiness: null, hasOrganization: true, loading: false, loadFailed: false, allowNewSharing: true };

  it("derives the org level from readiness, never from a picker", () => {
    expect(deriveShareAudience({ ...base, orgShared: true, readiness: "ready" }).orgRow.level).toBe("Can use");
    expect(deriveShareAudience({ ...base, orgShared: true, readiness: "blocked" }).orgRow.level).toBe("View only");
    expect(deriveShareAudience({ ...base, orgShared: true, readiness: null }).orgRow.level).toBeNull();
    expect(deriveShareAudience({ ...base, orgShared: false, readiness: "ready" }).orgRow.level).toBeNull();
  });

  it("keeps the public link off by default and only copies a live link", () => {
    const off = deriveShareAudience(base);
    expect(off.publicRow).toEqual({ on: false, togglable: true, subtitle: "Off. Anyone with the link could open a read-only copy." });
    expect(off.copyUrl).toBeNull();
    const on = deriveShareAudience({ ...base, pageMode: "public", siteUrl: "https://matrix.page/x" });
    expect(on.copyUrl).toBe("https://matrix.page/x");
  });

  it("never offers to start a public link on a stop-only app", () => {
    expect(deriveShareAudience({ ...base, allowNewSharing: false }).publicRow.togglable).toBe(false);
    expect(deriveShareAudience({ ...base, allowNewSharing: false, pageMode: "public", siteUrl: "https://matrix.page/x" }).publicRow.togglable).toBe(true);
  });
});

describe("one share dialog (spec 2789 B1)", () => {
  it("keeps the tabbed panel while the team flag is off", async () => {
    render(<Host api={client()} organization={null} />);
    expect(await screen.findByRole("region", { name: "Share app" })).toBeTruthy();
    expect(screen.queryByTestId("share-dialog")).toBeNull();
  });

  it("shows owner, org row with its derived level, public link off, and no people field", async () => {
    configureShareAudienceLayout(() => true);
    render(<Host api={client()} organization={{ shared: true, readiness: "blocked" }} />);
    expect(await screen.findByTestId("share-dialog")).toBeTruthy();
    expect(screen.getByText("Share “Expense approvals”")).toBeTruthy();
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(screen.getByLabelText("Org access: View only")).toBeTruthy();
    expect(screen.getByText("Northwind org card")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Add people/)).toBeNull();
    await waitFor(() => expect(screen.getByText("Off. Anyone with the link could open a read-only copy.")).toBeTruthy());
    expect(screen.queryByText("Copy link")).toBeNull();
  });

  it("turns the public link on and offers Copy link", async () => {
    configureShareAudienceLayout(() => true);
    const api = client();
    render(<Host api={api} organization={null} />);
    const toggle = await screen.findByRole("switch", { name: "Public link" });
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.deploy).toHaveBeenCalledOnce());
    expect(await screen.findByText("Copy link")).toBeTruthy();
    expect(screen.getByText(`https://matrix.page/${SITE_ID}`)).toBeTruthy();
  });

  it("puts details and legacy pages under Access settings", async () => {
    configureShareAudienceLayout(() => true);
    render(<Host api={client()} organization={null} />);
    fireEvent.click(await screen.findByText("Access settings"));
    expect(screen.getByTestId("share-access-settings")).toBeTruthy();
  });
});

describe("sharing.openDialog (spec 2789 B1, for WS-10)", () => {
  it("opens the mounted host for that app and reports false when none is mounted", () => {
    const open = vi.fn();
    expect(openShareDialog({ kind: "app", appSlug: "expenses" })).toBe(false);
    const { unmount } = renderHook(() => useShareDialogRequests({ kind: "app", appSlug: "expenses" }, open));
    act(() => { expect(openShareDialog({ kind: "app", appSlug: "expenses" })).toBe(true); });
    expect(open).toHaveBeenCalledOnce();
    expect(openShareDialog({ kind: "app", appSlug: "other" })).toBe(false);
    unmount();
    expect(openShareDialog({ kind: "app", appSlug: "expenses" })).toBe(false);
  });
});

describe("sharing.sharedWithMe (spec 2789 B1, for WS-10)", () => {
  it("maps the caller's shared apps into the shared-with-me page, keeps the cursor, and answers an empty page for documents only", async () => {
    const { createTeamClient } = await import("../../../packages/ui/src/team/team-client.js");
    const scopeId = "33333333-3333-4333-8333-333333333333";
    const calls: string[] = [];
    const client = createTeamClient(async (_method, path) => {
      calls.push(path);
      return { status: 200, body: { items: [{
        scopeId, runtimeId: "vps:x", organizationId: "org_2share0000000000000000001", authorityGeneration: 1, appId: "expenses",
        catalogId: "44444444-4444-4444-8444-444444444444", readinessId: "55555555-5555-4555-8555-555555555555",
        registrationIncarnation: "a".repeat(64), buildId: "b".repeat(64), shareRevision: "1",
        owner: { actorId: "user_maya", displayName: "Maya Chen" }, name: "Expense approvals",
      }], nextCursor: "next" } };
    });
    const page = await client.sharing.sharedWithMe({ limit: 20 });
    expect(page).toEqual({ items: [{ kind: "app", id: scopeId, title: "Expense approvals", sharedBy: "Maya Chen", organizationId: "org_2share0000000000000000001", openPath: `/shared/app/${scopeId}` }], nextCursor: "next" });
    expect(calls[0]).toBe("/api/collaboration/shared-apps?fields=display&limit=20");
    expect(await client.sharing.sharedWithMe({ kinds: ["document"] })).toEqual({ items: [] });
    expect(calls).toHaveLength(1);
  });
});
