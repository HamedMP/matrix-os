// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainBacklinks } from "../../../packages/contracts/src/brain/index";
import { BacklinksPane } from "../../../packages/ui/src/brain/BacklinksPane";
import type { BrainClient } from "../../../packages/ui/src/brain/brain-client";

afterEach(cleanup);

const at = "2026-12-08T00:00:00.000Z";
const etag = (n: number) => n.toString(16).padStart(32, "0");
const snippet = { text: "Pricing is hard", highlights: [[0, 7]] as Array<[number, number]> };

function fake(initial: BrainBacklinks) {
  let data = initial;
  const etags: Record<string, string> = { "Inbox/B.md": etag(7), "Inbox/C.md": etag(9) };
  const client = {
    vault: { read: vi.fn(async (path: string) => ({ path, content: "x", etag: etags[path]!, updatedAt: at })) },
    notes: {
      backlinks: vi.fn(async () => data),
      linkMentions: vi.fn(async (input: { sourcePath: string }) => {
        data = { ...data, unlinked: data.unlinked.filter((entry) => entry.path !== input.sourcePath) };
        return { sourcePath: input.sourcePath, etag: etag(99), linked: 2 };
      }),
    },
  } as unknown as Pick<BrainClient, "notes" | "vault">;
  return client;
}

describe("Brain BacklinksPane", () => {
  const initial: BrainBacklinks = {
    path: "Projects/Pricing.md",
    linked: [{ path: "Inbox/A.md", title: "A", snippet, mentions: 1 }],
    unlinked: [
      { path: "Inbox/B.md", title: "B", snippet, mentions: 2 },
      { path: "Inbox/C.md", title: "C", snippet, mentions: 2 },
    ],
  };

  it("lists linked and unlinked mentions with highlighted snippets", async () => {
    render(<BacklinksPane client={fake(initial)} path="Projects/Pricing.md" changeSeq={0} onOpenNote={vi.fn()} />);
    expect(await screen.findByText("Inbox / A")).toBeInTheDocument();
    expect(screen.getByText("Unlinked mentions")).toBeInTheDocument();
    expect(document.querySelectorAll("mark")[0]!.textContent).toBe("Pricing");
  });

  it("Link all sends one write per source note, each with that note's current etag", async () => {
    const client = fake(initial);
    render(<BacklinksPane client={client} path="Projects/Pricing.md" changeSeq={0} onOpenNote={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Link all" }));
    await waitFor(() => expect(screen.getByText("Linked 4 mentions in 2 notes")).toBeInTheDocument());
    expect(client.notes.linkMentions).toHaveBeenCalledTimes(2);
    expect(client.notes.linkMentions).toHaveBeenNthCalledWith(1, { sourcePath: "Inbox/B.md", targetPath: "Projects/Pricing.md", baseEtag: etag(7) });
    expect(client.notes.linkMentions).toHaveBeenNthCalledWith(2, { sourcePath: "Inbox/C.md", targetPath: "Projects/Pricing.md", baseEtag: etag(9) });
    expect(screen.queryByText("Unlinked mentions")).not.toBeInTheDocument();
  });

  it("Dismiss hides an unlinked row without writing", async () => {
    const client = fake(initial);
    render(<BacklinksPane client={client} path="Projects/Pricing.md" changeSeq={0} onOpenNote={vi.fn()} />);
    const dismiss = await screen.findAllByRole("button", { name: "Dismiss" });
    fireEvent.click(dismiss[0]!);
    expect(screen.queryByText("Inbox / B")).not.toBeInTheDocument();
    expect(client.notes.linkMentions).not.toHaveBeenCalled();
  });
});
