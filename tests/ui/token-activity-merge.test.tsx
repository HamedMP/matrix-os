// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@matrix-os/contracts/public-api";
import { MatrixClientError } from "@matrix-os/client";
import { MAX_ACTIVITY_ROWS_PER_SOURCE, mergeActivity, useTokenActivity, type TokenActivityClient } from "../../packages/ui/src/connect-agent";

const row = (id: string, at: string, computer = "primary"): ExternalAction => ({
  id, at, tokenId: "tok_aaaaaaaaaaaaaaaaaaaa", tokenName: "Claude Code", operation: "terminal.tabs.list",
  targetSummary: "", computer, result: "ok", errorCode: null,
});
afterEach(cleanup);

describe("token activity across the platform and this computer (re-review P1)", () => {
  // Fault: a platform call (computers.list, a proxy denial) never appears in Settings Activity.
  it("merges both sources newest first", () => {
    const merged = mergeActivity([
      { items: [row("c1", "2026-12-08T10:00:03Z"), row("c2", "2026-12-08T10:00:01Z")], more: false },
      { items: [row("p1", "2026-12-08T10:00:02Z", "platform")], more: false },
    ]);
    expect(merged.map((r) => r.id)).toEqual(["c1", "p1", "c2"]);
  });

  // Fault: with independent pages, an older row of one source shows above a newer, not-yet-loaded row of the other.
  it("shows nothing older than what a source with more pages has loaded", () => {
    const merged = mergeActivity([
      { items: [row("c1", "2026-12-08T10:00:05Z"), row("c2", "2026-12-08T10:00:01Z")], more: false },
      { items: [row("p1", "2026-12-08T10:00:04Z", "platform")], more: true },
    ]);
    expect(merged.map((r) => r.id)).toEqual(["c1", "p1"]);
  });

  it("keeps the rows that loaded and names the source that failed", async () => {
    const client: TokenActivityClient = {
      activity: vi.fn(async () => ({ items: [row("c1", "2026-12-08T10:00:03Z")], nextBefore: null })),
      platformActivity: vi.fn(async () => { throw new MatrixClientError("offline"); }),
    };
    function Probe() {
      const feed = useTokenActivity(client);
      return <div><span data-testid="ids">{(feed.items ?? []).map((r) => r.id).join(",")}</span><span data-testid="error">{feed.error ?? ""}</span></div>;
    }
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("ids").textContent).toBe("c1"));
    expect(screen.getByTestId("error").textContent).toMatch(/^Matrix account: /);
  });

  // Codex re-review 2 P2: past the cap, "Older" advanced the cursor while discarding every fetched row.
  it("stops paging a source at the row cap instead of silently skipping rows", async () => {
    const at = (i: number) => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) - i * 1000).toISOString();
    const pageOf = (from: number, count: number, next: string | null) =>
      ({ items: Array.from({ length: count }, (_, i) => row(`c${from + i}`, at(from + i))), nextBefore: next });
    const activity = vi.fn(async (input: { before?: string }) => input.before ? pageOf(MAX_ACTIVITY_ROWS_PER_SOURCE - 1, 50, "2") : pageOf(0, MAX_ACTIVITY_ROWS_PER_SOURCE - 1, "1"));
    const client = { activity, platformActivity: vi.fn(async () => ({ items: [], nextBefore: null })) } as TokenActivityClient;
    let feed!: ReturnType<typeof useTokenActivity>;
    function Probe() { feed = useTokenActivity(client); return null; }
    render(<Probe />);
    await waitFor(() => expect(feed.items?.length).toBe(MAX_ACTIVITY_ROWS_PER_SOURCE - 1));
    await act(async () => { await feed.loadMore(); });
    expect(feed.items).toHaveLength(MAX_ACTIVITY_ROWS_PER_SOURCE);
    expect(feed.hasMore).toBe(false);
    expect(feed.capped).toBe(true);
    await act(async () => { await feed.loadMore(); });
    expect(activity).toHaveBeenCalledTimes(2);
  });

  it("pages each source with its own cursor and filters both by token", async () => {
    const activity = vi.fn(async (input: { before?: string }) => input.before
      ? { items: [row("c2", "2026-12-08T10:00:01Z")], nextBefore: null }
      : { items: [row("c1", "2026-12-08T10:00:05Z")], nextBefore: "41" });
    const platformActivity = vi.fn(async (input: { before?: string }) => input.before
      ? { items: [], nextBefore: null }
      : { items: [row("p1", "2026-12-08T10:00:03Z", "platform")], nextBefore: "7" });
    // Hosts pass their client's stable `tokens` namespace.
    const client = { activity, platformActivity } as TokenActivityClient;
    let feed!: ReturnType<typeof useTokenActivity>;
    function Probe() { feed = useTokenActivity(client); return null; }
    render(<Probe />);
    await waitFor(() => expect(feed.items?.map((r) => r.id)).toEqual(["c1"]));
    expect(feed.hasMore).toBe(true);
    await act(async () => { await feed.loadMore(); });
    expect(activity).toHaveBeenLastCalledWith({ before: "41" });
    expect(platformActivity).toHaveBeenLastCalledWith({ before: "7" });
    expect(feed.items?.map((r) => r.id)).toEqual(["c1", "p1", "c2"]);
    expect(feed.hasMore).toBe(false);
    await act(async () => { feed.setFilter("tok_bbbbbbbbbbbbbbbbbbbb"); });
    expect(activity).toHaveBeenLastCalledWith({ tokenId: "tok_bbbbbbbbbbbbbbbbbbbb" });
    expect(platformActivity).toHaveBeenLastCalledWith({ tokenId: "tok_bbbbbbbbbbbbbbbbbbbb" });
  });
});
