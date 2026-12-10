// @vitest-environment jsdom
/**
 * Figma fidelity for the Mail frames (section 72 and M10.4): the states each
 * frame shows, rendered over the real store with a fake provider.
 * - M.1 `3166:120947`: account header, folder rail, list rows, thread toolbar.
 * - M.3 `3166:121736`: the Assistant panel header and actions.
 * - M10.4 `3231:9671`: phone rows, review pills and the large-title header.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadRow } from "../../../../home/apps/mail/src/ui/ThreadRow";
import { COMPACT_QUERY } from "../../../../home/apps/mail/src/ui/use-compact";
import { COMPACT_REVIEW_ROW_HEIGHT, COMPACT_ROW_HEIGHT, ROW_HEIGHT, rowLayout } from "../../../../home/apps/mail/src/ui/row-layout";
import { mobileSubtitle } from "../../../../home/apps/mail/src/ui/MobileHeader";
import { threadKey } from "../../../../home/apps/mail/src/model/ids";
import { GMAIL, message, summary, thread } from "../model/fixtures";
import { renderWorkspace } from "./harness";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
});

const ada = { name: "Ada Lovelace", address: "ada@analytica.io" };
const inbox = [
  summary("t1", { subject: "Invoice #4821 overdue", unread: true, participants: [ada, { name: "Me", address: GMAIL.address }], messageCount: 1 }),
  summary("t2", { subject: "Your flight to Lisbon", hasAttachments: true, messageCount: 2 }),
];

function stubPhone(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === COMPACT_QUERY ? matches : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe("M.1 3-pane inbox", () => {
  // Fault: the rail loses the account header (initials, name, provider) the frame shows above the folders.
  it("heads the rail with the account initials, name, address and provider", async () => {
    await renderWorkspace(inbox);
    const account = screen.getByRole("region", { name: GMAIL.displayName });
    expect(within(account).getByText("Gmail")).toBeTruthy();
    expect(account.querySelector(".mail-account__avatar")?.textContent).toBe("ME");
    expect(within(account).getByText(GMAIL.address)).toBeTruthy();
  });

  // Fault: the thread toolbar shows labels or loses an action the frame has, or Close is not last.
  it("shows the icon-only thread toolbar with Close at the end", async () => {
    const { store } = await renderWorkspace(inbox, (provider) => {
      provider.threads.t1 = thread("t1", [message("m1", { subject: "Invoice #4821 overdue", from: ada })], { subject: "Invoice #4821 overdue" });
    });
    await act(async () => {
      await store.openThread(threadKey(GMAIL.id, "t1"));
    });
    const toolbar = await screen.findByRole("toolbar", { name: "Conversation actions" });
    const names = within(toolbar).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual(["Reply", "Reply all", "Forward", "Archive", "Move to trash", "Flag", "Mark as unread", "Close conversation"]);
    expect(toolbar.textContent).toBe("");
  });

  // Fault: the list header loses the conversation count the frame shows next to the select-all box.
  it("counts the conversations above the list", async () => {
    await renderWorkspace(inbox);
    expect(screen.getByText("2 conversations")).toBeTruthy();
  });
});

describe("M.3 Assistant panel", () => {
  // Fault: the panel keeps the old "Mail assistant" title or the chip row instead of the frame's stacked actions.
  it("opens with the rabbit header and the stacked actions", async () => {
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async () => ({ text: "ok" }) } };
    await renderWorkspace(inbox);
    fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
    const panel = await screen.findByRole("complementary", { name: "Assistant" });
    await waitFor(() => expect(within(panel).getByRole("button", { name: "Summarize the thread" })).toBeTruthy(), { timeout: 5000 });
    expect(within(panel).getByRole("button", { name: "Draft a reply" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Close Assistant" })).toBeTruthy();
    expect(within(panel).getByText("Assistant", { selector: ".mail-agent__title" })).toBeTruthy();
  });
});

describe("M10.4 phone inbox", () => {
  // Fault: phone rows keep the desktop height, so the review pill is clipped or rows overlap.
  it("lays out phone rows by content and finds rows by offset", () => {
    const keys = ["a", "b", "c"] as never[];
    const layout = rowLayout(keys, true, new Set(["b"] as never[]));
    expect(layout.offsets).toEqual([0, COMPACT_ROW_HEIGHT, COMPACT_ROW_HEIGHT + COMPACT_REVIEW_ROW_HEIGHT, 2 * COMPACT_ROW_HEIGHT + COMPACT_REVIEW_ROW_HEIGHT]);
    expect(layout.indexAt(0)).toBe(0);
    expect(layout.indexAt(COMPACT_ROW_HEIGHT)).toBe(1);
    expect(layout.indexAt(COMPACT_ROW_HEIGHT + COMPACT_REVIEW_ROW_HEIGHT - 1)).toBe(1);
    expect(rowLayout(keys, false, new Set()).offsets[3]).toBe(3 * ROW_HEIGHT);
  });

  // Fault: a conversation with an agent draft waiting shows no review pill on the phone row.
  it("marks a row whose agent draft waits for review", () => {
    render(
      <div role="grid">
        <ThreadRow
          threadKey={threadKey(GMAIL.id, "t1")} summary={inbox[0]} index={0} top={0} height={COMPACT_REVIEW_ROW_HEIGHT} review
          selected={false} focused={false} open={false} pending={false} now={Date.parse("2026-11-10T21:00:00Z")} timeZone="UTC" ownAddresses={[GMAIL.address]}
          onRowClick={() => undefined} onCheck={() => undefined} onDragStart={() => undefined} onDragEnd={() => undefined}
        />
      </div>,
    );
    expect(screen.getByText("Draft by The rabbit · review")).toBeTruthy();
    expect(screen.getByRole("row").style.height).toBe(`${COMPACT_REVIEW_ROW_HEIGHT}px`);
  });

  // Fault: the subtitle drops the waiting drafts, or shows "0 drafts" when none wait.
  it("words the subtitle like the frame", () => {
    expect(mobileSubtitle("hamed@example.com", 2)).toBe("hamed@ · 2 drafts waiting for you");
    expect(mobileSubtitle("hamed@example.com", 1)).toBe("hamed@ · 1 draft waiting for you");
    expect(mobileSubtitle("hamed@example.com", 0)).toBe("hamed@");
  });

  // Fault: a phone-width window still renders the desktop list header and checkboxes instead of the large title.
  it("shows the large-title header and drops the bulk bar at phone width", async () => {
    stubPhone(true);
    await renderWorkspace(inbox);
    const list = screen.getByRole("region", { name: "Conversation list" });
    expect(within(list).getByRole("heading", { name: "Mail" })).toBeTruthy();
    expect(within(list).getByText("me@")).toBeTruthy();
    expect(within(list).queryByRole("toolbar", { name: "List actions" })).toBeNull();
    expect(within(list).getByRole("button", { name: "Search mail" })).toBeTruthy();
  });

  // Fault: the desktop layout picks up the phone header.
  it("keeps the desktop list header on a wide window", async () => {
    stubPhone(false);
    await renderWorkspace(inbox);
    const list = screen.getByRole("region", { name: "Conversation list" });
    expect(within(list).queryByRole("heading", { name: "Mail" })).toBeNull();
    expect(within(list).getByRole("toolbar", { name: "List actions" })).toBeTruthy();
  });
});
