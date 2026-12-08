// @vitest-environment jsdom
/**
 * The Mail home (spec 2788 MAIL-7, §8; Figma H.3): deterministic triage
 * buckets over the synced inbox only, counts from code, and the Home entry
 * above the mailboxes. Renderer tests over the real store with a fake provider.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { triage, triageSentence, bucketOf } from "../../../../home/apps/mail/src/ui/home/triage-buckets";
import { summarizeGmailThread } from "../../../../home/apps/_shared/office-accounts/mail/gmail-normalize";
import { GMAIL, message, summary, thread } from "../model/fixtures";
import { NOW, renderWorkspace } from "../ui/harness";

afterEach(() => cleanup());

const OWNER = GMAIL.address;
const ada = { name: "Ada", address: "ada@example.com" };
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

const threads = [
  summary("t1", { subject: "Invoice overdue", lastFrom: ada, participants: [ada, { address: OWNER }], lastRecipients: [{ address: OWNER }], lastMessageAt: hoursAgo(1) }),
  summary("t2", { subject: "Security review", lastFrom: { address: OWNER }, participants: [{ address: OWNER }, ada], lastMessageAt: hoursAgo(48) }),
  summary("t3", { subject: "Fresh reply", lastFrom: { address: OWNER }, participants: [{ address: OWNER }, ada], lastMessageAt: hoursAgo(2) }),
  summary("t4", { subject: "This week in tech", lastFrom: { address: "news@product.example" }, participants: [{ address: OWNER }], bulk: true, lastMessageAt: hoursAgo(3) }),
  summary("t5", { subject: "Payout sent", lastFrom: { address: "receipts@stripe.com" }, participants: [{ address: OWNER }], lastMessageAt: hoursAgo(5) }),
  summary("t6", { subject: "Group chatter", lastFrom: ada, participants: [ada, { address: "team@example.com" }], lastMessageAt: hoursAgo(6) }),
];

describe("Mail triage buckets (§8)", () => {
  it("counts a reply only when the latest Gmail message is addressed to the mailbox", () => {
    const raw = {
      id: "latest",
      messages: [
        { internalDate: "10", payload: { headers: [{ name: "To", value: OWNER }] } },
        { internalDate: "20", payload: { headers: [
          { name: "From", value: ada.address }, { name: "To", value: "someone-else@example.com" },
        ] } },
      ],
    };
    const normalized = summarizeGmailThread(raw, GMAIL.id);
    expect(normalized.participants).toContainEqual({ address: OWNER });
    expect(bucketOf(normalized, new Set([OWNER]), NOW)).toBeNull();
  });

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
    expect(triageSentence(summaryOf)).toBe("1 needs a reply, 1 is waiting on others, 1 newsletter, 1 receipt.");
  });
});

describe("Mail home", () => {
  it("labels the previous counts as saved data after refresh fails", async () => {
    const { provider, store } = await renderWorkspace([threads[4]]);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(screen.getByText(/Nothing needs a reply/)).toBeTruthy();
    provider.onListThreads = () => Promise.reject(new Error("network is unavailable"));
    await act(async () => { await store.refresh(); });
    expect(await screen.findByText(/Showing saved triage/)).toBeTruthy();
    expect(screen.queryByText(/Nothing needs a reply/)).toBeNull();
  });

  // Fault: the Home entry is missing, or the buckets do not render from the synced inbox.
  it("opens from the rail with the greeting, counts and bucket cards", async () => {
    await renderWorkspace(threads);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    const home = screen.getByRole("region", { name: "Mail home" });
    expect(within(home).getByRole("heading", { level: 2 }).textContent).toMatch(/^Good (morning|afternoon|evening)$/);
    expect(within(home).getByText(/1 needs a reply/)).toBeTruthy();
    expect(within(home).getByText("Based on the last 6 conversations.")).toBeTruthy();
    expect(within(home).getByRole("heading", { name: /Needs reply/ }).textContent).toContain("1");
    expect(within(home).getByText("Payout sent")).toBeTruthy();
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
      expect(screen.getByRole("complementary", { name: "Mail agent" })).toBeTruthy();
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
      fireEvent.click(await screen.findByRole("button", { name: /Ask about this/ }, { timeout: 10_000 }));
      expect(await screen.findByRole("button", { name: "Remove Ask about ‘Invoice overdue’" }, { timeout: 10_000 })).toBeTruthy();
      expect(screen.getByRole("button", { name: "What do they need from me?" })).toBeTruthy();
    } finally {
      delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
    }
  });
});
