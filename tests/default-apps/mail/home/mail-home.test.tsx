// @vitest-environment jsdom
/**
 * The Mail home (spec 2788 MAIL-7, §8; Figma H.3): deterministic triage
 * buckets over the synced inbox only, counts from code, and the Home entry
 * above the mailboxes. Renderer tests over the real store with a fake provider.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { ToastProvider } from "../../../../home/apps/_shared/office-ui";
import { createMailStore, noMailCache } from "../../../../home/apps/mail/src/model";
import { MailWorkspace } from "../../../../home/apps/mail/src/ui/MailWorkspace";
import { FakeProvider } from "../model/fake-provider";
import { fakeBridge } from "../ui/harness";
import { afterEach, describe, expect, it } from "vitest";
import { triage, triageSentence, bucketOf, waitingAge } from "../../../../home/apps/mail/src/ui/home/triage-buckets";
import { GMAIL, GMAIL_FOLDERS, message, summary, thread } from "../model/fixtures";
import { NOW, renderWorkspace } from "../ui/harness";

afterEach(() => cleanup());

const OWNER = GMAIL.address;
const ada = { name: "Ada", address: "ada@example.com" };
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

const threads = [
  summary("t1", { subject: "Invoice overdue", lastFrom: ada, participants: [ada, { address: OWNER }], lastMessageAt: hoursAgo(1) }),
  summary("t2", { subject: "Security review", lastFrom: { address: OWNER }, participants: [{ address: OWNER }, ada], lastMessageAt: hoursAgo(48) }),
  summary("t3", { subject: "Fresh reply", lastFrom: { address: OWNER }, participants: [{ address: OWNER }, ada], lastMessageAt: hoursAgo(2) }),
  summary("t4", { subject: "This week in tech", lastFrom: { address: "news@product.example" }, participants: [{ address: OWNER }], bulk: true, lastMessageAt: hoursAgo(3) }),
  summary("t5", { subject: "Payout sent", lastFrom: { address: "receipts@stripe.com" }, participants: [{ address: OWNER }], lastMessageAt: hoursAgo(5) }),
  summary("t6", { subject: "Group chatter", lastFrom: ada, participants: [ada, { address: "team@example.com" }], lastMessageAt: hoursAgo(6) }),
];

describe("Mail triage buckets (§8)", () => {
  // Fault: a bucket rule drifts (a newsletter counted as needs reply, a fresh own reply counted as waiting).
  it("puts each conversation in exactly the bucket the rules name", () => {
    const own = new Set([OWNER]);
    expect(threads.map((thread) => bucketOf(thread, own, NOW))).toEqual(["needsReply", "waitingOn", null, "newsletters", "receipts", null]);
  });

  // Fault: "Nothing needs a reply" is claimed before any conversation synced (vacuous success).
  it("says nothing before a sync and counts only synced conversations", () => {
    expect(triageSentence(triage([], [OWNER], NOW))).toBe("");
    const summaryOf = triage(threads, [OWNER], NOW);
    expect(summaryOf.basedOn).toBe(6);
    expect(triageSentence(summaryOf)).toBe("1 to reply · 1 waiting · 1 newsletter.");
  });

  // Fault: an empty needs-reply bucket reads as a count of zero instead of plain words (Figma H.3 copy).
  it("says when nothing needs a reply", () => {
    expect(triageSentence(triage([threads[3]], [OWNER], NOW))).toBe("Nothing to reply to · 0 waiting · 1 newsletter.");
  });

  // Fault: a Waiting on row shows no age, or rounds a fresh wait down to "0 days".
  it("ages Waiting on rows in whole days, at least one", () => {
    expect(waitingAge(threads[1], NOW)).toBe("2 days");
    expect(waitingAge(summary("w", { lastMessageAt: hoursAgo(25) }), NOW)).toBe("1 day");
  });
});

describe("Mail home", () => {
  // Fault: the Home entry is missing, or the buckets do not render from the synced inbox.
  it("opens from the rail with the greeting, counts and bucket cards", async () => {
    await renderWorkspace(threads);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    const home = screen.getByRole("region", { name: "Mail home" });
    expect(within(home).getByRole("heading", { level: 2 }).textContent).toMatch(/^Good (morning|afternoon|evening)$/);
    expect(within(home).getByText(/1 to reply · 1 waiting/)).toBeTruthy();
    // The basis of the counts sits behind an info tip, not in the sentence (H.3 keeps the line short).
    expect(within(home).getByRole("img", { name: "Based on the last 6 conversations." })).toBeTruthy();
    expect(within(home).getByRole("heading", { name: /Needs reply/ }).textContent).toContain("1");
    expect(within(home).getByText("Payout sent")).toBeTruthy();
    expect(within(home).getByText("Security review · 2 days")).toBeTruthy();
    // Waiting on names the person the owner waits for, not the owner who sent last.
    const waiting = within(home).getByRole("region", { name: /Waiting on/ });
    expect(within(waiting).getByText("Ada")).toBeTruthy();
  });

  // Fault: the home keeps the inbox chrome (search row, account tree) instead of the H.3 nav and header.
  it("shows the H.3 nav, the mailbox switcher and no search row", async () => {
    await renderWorkspace(threads);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    const nav = screen.getByRole("navigation", { name: "Mailboxes" });
    expect(within(nav).getAllByRole("button").map((button) => button.textContent)).toEqual(["Home", "Inbox2", "Starred", "Drafts", "Sent", "All mail"]);
    expect(within(nav).queryByText("Gmail")).toBeNull();
    expect(screen.queryByRole("searchbox", { name: "Search mail" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mailbox: Me" }));
    const menu = await screen.findByRole("dialog", { name: "Mailboxes" });
    expect(within(menu).getByText(GMAIL.address)).toBeTruthy();
    expect(within(menu).getByText("Settings → Integrations")).toBeTruthy();
  });

  // Fault: a home nav entry does not leave the home for that folder's list.
  it("opens a folder from the home nav", async () => {
    const { store } = await renderWorkspace(threads);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    const nav = screen.getByRole("navigation", { name: "Mailboxes" });
    await act(async () => {
      fireEvent.click(within(nav).getByRole("button", { name: /^Sent/ }));
    });
    expect(screen.queryByRole("region", { name: "Mail home" })).toBeNull();
    const sent = GMAIL_FOLDERS.find((folder) => folder.role === "sent")!;
    expect(store.getSnapshot().activeView).toContain(sent.id);
  });

  // Fault: picking a conversation on the home does not open it in the inbox.
  it("opens a conversation from a bucket in the reading pane", async () => {
    await renderWorkspace(threads);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(screen.getByRole("button", { name: /Invoice overdue/ }));
    expect(screen.queryByRole("region", { name: "Mail home" })).toBeNull();
    expect(screen.getByRole("region", { name: "Reading pane" })).toBeTruthy();
  });
});

describe("Mail home with two mailboxes", () => {
  const WORK = { id: "gmail:work@example.com", provider: "gmail" as const, address: "work@example.com", displayName: "Work" };

  async function renderTwo() {
    const personal = new FakeProvider(GMAIL_FOLDERS);
    personal.pageSize = 50;
    personal.lists.INBOX = threads;
    const work = new FakeProvider(GMAIL_FOLDERS);
    work.pageSize = 50;
    work.lists.INBOX = [summary("w1", { accountId: WORK.id, subject: "Work invoice", lastFrom: ada, participants: [ada, { address: WORK.address }], lastMessageAt: hoursAgo(1) })];
    const entries = [{ account: GMAIL, provider: personal }, { account: WORK, provider: work }];
    const store = createMailStore({ accounts: entries, cache: noMailCache, now: () => NOW, timeZone: "UTC", pageSize: 50 });
    render(<ToastProvider><MailWorkspace store={store} entries={entries} bridge={fakeBridge()} now={() => NOW} timeZone="UTC" ai={null} /></ToastProvider>);
    await act(async () => {
      await store.start();
    });
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    return store;
  }

  // Fault: home counts every mailbox while the switcher names one, or switching leaves the old mailbox's rows.
  it("scopes the home to the mailbox the switcher shows", async () => {
    await renderTwo();
    const home = screen.getByRole("region", { name: "Mail home" });
    expect(within(home).queryByText("Work invoice")).toBeNull();
    expect(within(home).getByText("Invoice overdue")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mailbox: Me" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Mailboxes" })).getByRole("button", { name: /^Work/ }));
    expect(within(home).getByText("Work invoice")).toBeTruthy();
    expect(within(home).queryByText("Invoice overdue")).toBeNull();
  });

  // Fault: New message and Open all ignore the chosen mailbox (wrong sender, another mailbox's list).
  it("composes from and opens the chosen mailbox", async () => {
    const store = await renderTwo();
    fireEvent.click(screen.getByRole("button", { name: "Mailbox: Me" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Mailboxes" })).getByRole("button", { name: /^Work/ }));
    fireEvent.click(screen.getByRole("button", { name: "New message" }));
    expect(Object.values(store.getSnapshot().drafts).map((draft) => draft.accountId)).toEqual([WORK.id]);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("region", { name: /Needs reply/ })).getByRole("button", { name: "Open all" }));
    });
    expect(store.getSnapshot().activeView).toContain(WORK.id);
  });
});

describe("Mail Ask a rabbit", () => {
  // Fault: the request never reaches the Mail agent, or the box shows without a model.
  it("runs the request in the Mail agent beside the home", async () => {
    const prompts: string[] = [];
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "No one is waiting." }; } } };
    try {
      await renderWorkspace(threads);
      fireEvent.click(screen.getByRole("button", { name: "Home" }));
      const box = screen.getByRole("region", { name: "Ask a rabbit" });
      fireEvent.click(within(box).getByRole("button", { name: /Who am I waiting on\?/ }));
      await waitFor(() => expect(prompts.some((prompt) => prompt.includes("Who am I waiting on?"))).toBe(true));
      expect(screen.getByRole("complementary", { name: "Assistant" })).toBeTruthy();
    } finally {
      delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
    }
  });
});

describe("Mail Ask about this (MAIL-6)", () => {
  // Fault: the conversation is not pinned, so the agent answers without knowing what the owner means.
  it("pins the open conversation in the Mail agent", async () => {
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async () => ({ text: "ok" }) } };
    try {
      await renderWorkspace(threads, (provider) => {
        provider.threads.t1 = thread("t1", [message("m1", { subject: "Invoice overdue" })], { subject: "Invoice overdue" });
      });
      fireEvent.click(screen.getByRole("button", { name: "Home" }));
      fireEvent.click(screen.getByRole("button", { name: /Invoice overdue/ }));
      await screen.findByRole("heading", { name: "Invoice overdue" }, { timeout: 10_000 });
      // M.1: no Ask chip while the Assistant is closed; M.3: the chip sits under the conversation once it is open.
      expect(screen.queryByRole("button", { name: /Ask about “Invoice overdue”/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
      fireEvent.click(await screen.findByRole("button", { name: /Ask about “Invoice overdue”/ }, { timeout: 10_000 }));
      expect(await screen.findByRole("button", { name: "Remove Ask about ‘Invoice overdue’" }, { timeout: 10_000 })).toBeTruthy();
      expect(screen.getByRole("button", { name: "What do they need from me?" })).toBeTruthy();
    } finally {
      delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
    }
  });

  // Fault: Cmd+J does nothing, so the shortcut the chip shows is a lie.
  it("pins the open conversation with Cmd+J", async () => {
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async () => ({ text: "ok" }) } };
    try {
      await renderWorkspace(threads, (provider) => {
        provider.threads.t1 = thread("t1", [message("m1", { subject: "Invoice overdue" })], { subject: "Invoice overdue" });
      });
      fireEvent.click(screen.getByRole("button", { name: "Home" }));
      fireEvent.click(screen.getByRole("button", { name: /Invoice overdue/ }));
      await screen.findByRole("heading", { name: "Invoice overdue" }, { timeout: 10_000 });
      fireEvent.keyDown(document.body, { key: "j", metaKey: true });
      expect(await screen.findByRole("button", { name: "Remove Ask about ‘Invoice overdue’" }, { timeout: 10_000 })).toBeTruthy();
    } finally {
      delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
    }
  });
});
