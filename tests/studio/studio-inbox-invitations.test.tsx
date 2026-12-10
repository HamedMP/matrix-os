// @vitest-environment jsdom
// Spec 2789 §19 journey 100.7 (Figma `3653:844` Invitation in the Inbox, ENG-767): the Inbox's Invitations, fed by WS-11's
// pending-shares source through the host. Faults detected: a list kept across a re-created source (another session or
// organization's invitations shown); Accept not opening the shared tab, or opening it after a failure; Decline offered
// on a first-open grant; an offline row offering actions; double submits while a decision is pending; a fresh request
// id on a retry of the same decision (or a reused one after a conflict); a conflict leaving a stale list; no paging or an
// uncapped list; a provider message or a guessed owner name shown; the list leaking into session replay; the Inbox
// subline, tab and count ignoring invitations; the shared tab's pending state not showing the same row.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildInboxModel, INBOX_INVITATIONS_MAX, StudioInbox, StudioInboxContext, StudioInboxInvitationRow, StudioInboxSurface, StudioSharedInvitation, studioHost,
  useStudioInboxInvitations, type SidebarSources, type StudioInboxInvitation, type StudioInboxInvitationsSource,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const locator = (n: number, kind: StudioInboxInvitation["locator"]["kind"] = "folder") => ({
  scopeId: uuid(n), runtimeId: "vps-owner-1", ownerId: "user_owner", kind, authorityGeneration: 3,
});
const named = (n: number, extra: Partial<StudioInboxInvitation> = {}): StudioInboxInvitation => ({
  key: `inv-${n}`, locator: locator(n), preview: { ownerName: "Nima Naderi", role: "editor" },
  decision: { kind: "invitation", id: uuid(500 + n), revision: "4" }, ...extra,
});
const grant = (n: number): StudioInboxInvitation => ({ key: `grant-${n}`, locator: locator(n, "chat"), preview: {}, decision: { kind: "grant", id: uuid(700 + n) } });
const offline = (n: number): StudioInboxInvitation => ({ key: `off-${n}`, locator: locator(n, "terminal"), preview: { offline: true }, decision: null });

function source(pages: Array<{ items: StudioInboxInvitation[]; nextCursor?: string }> = [{ items: [named(1)] }]) {
  const list = vi.fn(async (cursor?: string) => pages[cursor ? Number(cursor) : 0] ?? { items: [] });
  const accept = vi.fn(async () => ({ ok: true as const }));
  const decline = vi.fn(async () => ({ ok: true as const }));
  return { list, accept, decline } satisfies StudioInboxInvitationsSource & Record<string, unknown>;
}

function Harness({ src, open }: { src: StudioInboxInvitationsSource | null; open?: (l: StudioInboxInvitation["locator"]) => void }) {
  const view = useStudioInboxInvitations(src, open ? { openShared: open } : undefined);
  return (
    <ul className="ph-no-capture" data-testid="list">
      {view.items.map((item) => <StudioInboxInvitationRow key={item.key} item={item} view={view} />)}
      {view.hasMore ? <li><button type="button" onClick={view.showMore}>Show more</button></li> : null}
    </ul>
  );
}

describe("Inbox invitations (100.7)", () => {
  it("re-lists from scratch when the host re-creates the source (session or organization change)", async () => {
    const a = source([{ items: [named(1)] }]);
    const b = source([{ items: [named(2, { preview: { ownerName: "Riley Hart", role: "viewer" } })] }]);
    const view = render(<Harness src={a} />);
    expect(await screen.findByText("Nima Naderi invited you to a folder")).toBeInTheDocument();
    view.rerender(<Harness src={b} />);
    expect(await screen.findByText("Riley Hart invited you to a folder")).toBeInTheDocument();
    expect(screen.queryByText("Nima Naderi invited you to a folder")).not.toBeInTheDocument();
    view.rerender(<Harness src={null} />);
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("Accept runs once with a request id, disables the row while pending, then opens the shared tab", async () => {
    const src = source();
    let release!: (value: { ok: true }) => void;
    src.accept.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const open = vi.fn();
    render(<Harness src={src} open={open} />);
    const accept = await screen.findByRole("button", { name: "Accept" });
    fireEvent.click(accept);
    expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(src.accept).toHaveBeenCalledTimes(1);
    const [item, requestId] = src.accept.mock.calls[0]! as unknown as [StudioInboxInvitation, string];
    expect(item.key).toBe("inv-1");
    expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(open).not.toHaveBeenCalled();
    await act(async () => { release({ ok: true }); });
    expect(open).toHaveBeenCalledWith(locator(1));
  });

  it("by default Accept opens the contract's shared ref through the bound Studio host", async () => {
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      render(<Harness src={source()} />);
      fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
      await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    } finally { unbind(); }
    expect(openTab.mock.calls[0]![0]).toEqual({ kind: "shared", resourceKind: "folder", scopeId: uuid(1), runtimeId: "vps-owner-1", ownerId: "user_owner", authorityGeneration: 3 });
  });

  it("offers Decline only on named invitations; a grant is Accept only; an offline row has no actions", async () => {
    render(<Harness src={source([{ items: [named(1), grant(2), offline(3)] }])} />);
    const rows = await screen.findAllByRole("listitem");
    expect(within(rows[0]!).getByRole("button", { name: "Decline" })).toBeInTheDocument();
    expect(within(rows[1]!).getByRole("button", { name: "Accept" })).toBeInTheDocument();
    expect(within(rows[1]!).queryByRole("button", { name: "Decline" })).not.toBeInTheDocument();
    expect(within(rows[2]!).queryAllByRole("button")).toHaveLength(0);
    expect(rows[2]).toHaveTextContent("The owner's computer is offline");
  });

  it("names no one without a verified owner: the generic kind label and a teammate's computer", async () => {
    render(<Harness src={source([{ items: [grant(2)] }])} />);
    expect(await screen.findByText("Shared chat")).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toHaveTextContent("Chat on a teammate's computer");
  });

  it("Decline removes the row without opening anything", async () => {
    const src = source();
    const open = vi.fn();
    render(<Harness src={src} open={open} />);
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Decline" })).not.toBeInTheDocument());
    expect(src.decline).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("an offline failure shows app copy and a retry reuses the same request id", async () => {
    const src = source();
    src.accept.mockResolvedValueOnce({ ok: false, reason: "offline" } as never);
    render(<Harness src={src} />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nima Naderi's computer is offline. Try again when it's back.");
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(src.accept).toHaveBeenCalledTimes(2));
    expect(src.accept.mock.calls[1]![1]).toBe(src.accept.mock.calls[0]![1]);
  });

  it("a conflict (unavailable) refreshes the list, and the next attempt gets a fresh request id", async () => {
    const src = source();
    src.accept.mockResolvedValueOnce({ ok: false, reason: "unavailable" } as never);
    render(<Harness src={src} />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This invitation changed or is no longer available.");
    await waitFor(() => expect(src.list).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(src.accept).toHaveBeenCalledTimes(2));
    expect(src.accept.mock.calls[1]![1]).not.toBe(src.accept.mock.calls[0]![1]);
  });

  it("pages with the source's cursor and caps the list", async () => {
    const many = Array.from({ length: INBOX_INVITATIONS_MAX }, (_, index) => named(index + 10));
    const src = source([{ items: [named(1)], nextCursor: "1" }, { items: many, nextCursor: "2" }]);
    render(<Harness src={src} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await waitFor(() => expect(src.list).toHaveBeenLastCalledWith("1", expect.any(AbortSignal)));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(INBOX_INVITATIONS_MAX));
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  it("the Inbox shows an Invitations section and tab, counts them in the subline, and keeps them out of replay", async () => {
    const sources: SidebarSources = { computers: [] };
    const model = buildInboxModel(sources);
    function Page() {
      const view = useStudioInboxInvitations(useState1(source([{ items: [named(1), grant(2)] }])));
      return <StudioInbox model={model} onOpen={() => undefined} invitations={view} />;
    }
    render(<Page />);
    const section = await screen.findByRole("region", { name: /Invitations/ });
    expect(section.closest(".ph-no-capture")).not.toBeNull();
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText(/2 invitations/)).toBeInTheDocument();
    // Not the all-clear empty state: invitations are waiting.
    expect(screen.queryByRole("heading", { name: /Nothing needs you right now/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Invitations/ }));
    expect(within(screen.getByRole("tabpanel")).getAllByRole("listitem")).toHaveLength(2);
  });

  it("the registered Inbox tab renders the host's invitations", async () => {
    function Host() {
      const view = useStudioInboxInvitations(useState1(source([{ items: [named(1)] }])));
      const host = React.useMemo(() => ({ sources: { computers: [] }, onOpen: () => undefined, invitations: view }), [view]);
      return <StudioInboxContext.Provider value={host}><StudioInboxSurface /></StudioInboxContext.Provider>;
    }
    render(<Host />);
    expect(await screen.findByText("Nima Naderi invited you to a folder")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Invitations/ })).toBeInTheDocument();
  });

  it("the shared tab's pending state renders the same row for its locator, else the generic copy", async () => {
    function Shared({ n }: { n: number }) {
      const view = useStudioInboxInvitations(useState1(source([{ items: [named(1)] }])));
      return <StudioSharedInvitation view={view} locator={locator(n)} />;
    }
    const view = render(<Shared n={1} />);
    expect(await screen.findByRole("button", { name: "Accept" })).toBeInTheDocument();
    view.unmount();
    render(<Shared n={9} />);
    expect(await screen.findByText("Waiting for you to accept")).toBeInTheDocument();
  });
});

function useState1<T>(value: T): T {
  const [stable] = React.useState(value);
  return stable;
}

describe("useStudioInboxInvitations without a source", () => {
  it("is empty and inert", () => {
    const { result } = renderHook(() => useStudioInboxInvitations(null));
    expect(result.current.items).toEqual([]);
    expect(result.current.hasMore).toBe(false);
  });
});
