// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/mail/src/App";
import { GMAIL_INBOX_LABEL, GMAIL_LABELS, GMAIL_MESSAGE_A1_FULL, GMAIL_THREAD_A_SUMMARY } from "../../office-accounts/mail/gmail-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function installBridge(enabled = false, beforeSave?: () => Promise<void>, reviewedDraftHtml?: string) {
  let changed: (() => void) | undefined;
  const service = vi.fn(async (_service: string, action: string, input: { threadId?: string; format?: string } = {}) => {
    switch (action) {
      case "list_labels": return { data: GMAIL_LABELS };
      case "get_label": return { data: GMAIL_INBOX_LABEL };
      case "batch_modify": return { data: {} };
      case "create_html_draft": {
        await beforeSave?.();
        return { data: { id: "provider-draft" } };
      }
      case "list_drafts": return { data: { drafts: [{ id: "original-draft", message: { id: GMAIL_MESSAGE_A1_FULL.id } }] } };
      case "update_draft": return { data: { id: "original-draft" } };
      case "send_draft": return { data: { id: "sent-message" } };
      case "list_threads_query": return { data: { threads: Array.from({ length: 25 }, (_, i) => ({ id: `t${i}` })) } };
      case "get_thread": {
        const draftMessage = reviewedDraftHtml ? {
          ...GMAIL_MESSAGE_A1_FULL, labelIds: ["DRAFT"], payload: {
            headers: GMAIL_MESSAGE_A1_FULL.payload.headers,
            mimeType: "text/html",
            body: { data: Buffer.from(reviewedDraftHtml).toString("base64url"), size: reviewedDraftHtml.length },
          },
        } : GMAIL_MESSAGE_A1_FULL;
        const messages = input.format === "full" ? [draftMessage] : GMAIL_THREAD_A_SUMMARY.messages;
        return { data: { ...GMAIL_THREAD_A_SUMMARY, id: input.threadId, messages } };
      }
      default: throw new Error(`Unexpected action ${action}`);
    }
  });
  const bridge = {
    features: { office_v2: enabled },
    onFeaturesChange(listener: () => void) { changed = listener; return () => { changed = undefined; }; },
    capabilities: async () => ({ version: 1, integrations: true, ai: false }),
    integrations: async () => [{ service: "gmail", account_label: "owner@example.com", status: "active" }],
    service,
  };
  vi.stubGlobal("MatrixOS", bridge);
  return { bridge, service, changed: () => changed?.() };
}

it("keeps the inbox inert until the host turns on office, then shows the loaded inbox", async () => {
  const { bridge, service, changed } = installBridge();
  render(<App />);
  expect(screen.getByText("Mail is coming soon")).toBeTruthy();
  expect(service).not.toHaveBeenCalled();
  await act(async () => { bridge.features.office_v2 = true; changed(); });
  const grid = await screen.findByRole("grid", { name: "Conversations" });
  expect(grid.getAttribute("aria-rowcount")).toBe("25");
  expect(screen.getAllByRole("row").length).toBeLessThan(25);
  expect(screen.getByText(/Up to date/).querySelector("time")).toBeTruthy();
});

it("prefetches a hovered mail row after 150 ms and opens the fetched conversation without a second read", async () => {
  const { service } = installBridge(true);
  render(<App />);
  const [row] = await screen.findAllByRole("row");
  const fullReads = () => service.mock.calls.filter(([, action, input]) => action === "get_thread" && input?.format === "full");
  vi.useFakeTimers();
  try {
    fireEvent.mouseEnter(row);
    await act(async () => { await vi.advanceTimersByTimeAsync(149); });
    expect(fullReads()).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fullReads()).toHaveLength(1);
    await act(async () => { fireEvent.click(row); });
    const frame = screen.getByTitle("Message from Lovelace, Ada");
    const html = frame.getAttribute("srcdoc") ?? "";
    expect(frame.getAttribute("sandbox")).not.toContain("allow-scripts");
    expect(html).toContain("Can we move the review");
    expect(html).not.toContain("<script>");
    expect(fullReads()).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("offers Undo for an optimistic bulk archive before sending any label change", async () => {
  const { service } = installBridge(true);
  render(<App />);
  const [row] = await screen.findAllByRole("row");
  fireEvent.click(within(row).getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Archive selected" }));
  expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("24");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("25");
  expect(service.mock.calls.some(([, action]) => action === "batch_modify")).toBe(false);
});

it("edits a rich draft and shows Draft saved only after Gmail acknowledges it", async () => {
  let release!: () => void;
  const saving = new Promise<void>((resolve) => { release = resolve; });
  const { service } = installBridge(true, () => saving);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "New message" }));
  const editor = screen.getByRole("textbox", { name: "Message" });
  expect(editor.getAttribute("contenteditable")).toBe("true");
  editor.innerHTML = "<p><strong>Hello!</strong></p>";
  fireEvent.input(editor);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(screen.queryByText("Draft saved")).toBeNull();
  await act(async () => { release(); });
  expect(await screen.findByText("Draft saved")).toBeTruthy();
  expect(service.mock.calls.find(([, action]) => action === "create_html_draft")?.[2]).toMatchObject({
    bodyHtml: expect.stringContaining("<strong>Hello!</strong>"),
  });
  expect(service.mock.calls.some(([, action]) => action === "send_draft")).toBe(false);
});

it("reopens Assistant redlines in a provider draft and sends exactly once after click and confirmation", async () => {
  const { service } = installBridge(true, undefined, '<p>Hello <ins class="redline-ins" title="Inserted by Assistant">from the Assistant</ins></p>');
  render(<App />);
  fireEvent.click((await screen.findAllByRole("row"))[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
  expect(await screen.findByText("Inserted by Assistant")).toBeTruthy();
  const sendCalls = () => service.mock.calls.filter(([, action]) => action === "send_draft");
  expect(sendCalls()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Send", exact: true }));
  const confirmation = await screen.findByRole("alertdialog", { name: "Unresolved changes" });
  expect(sendCalls()).toHaveLength(0);
  await act(async () => { fireEvent.click(within(confirmation).getByRole("button", { name: "Accept all and send" })); });
  await vi.waitFor(() => expect(sendCalls()).toHaveLength(1));
  expect(sendCalls()[0][2]).toEqual({ draftId: "original-draft" });
  const updated = service.mock.calls.find(([, action]) => action === "update_draft")?.[2];
  expect(updated).toMatchObject({ bodyText: expect.stringContaining("from the Assistant") });
  expect(updated).not.toMatchObject({ bodyHtml: expect.stringContaining("redline-ins") });
});

it("opens Settings Connect Apps from the no-account card and never calls Outlook", async () => {
  const { bridge, service } = installBridge(true);
  bridge.integrations = async () => [];
  const openApp = vi.fn();
  vi.stubGlobal("MatrixOS", { ...bridge, openApp });
  const view = render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect an account" }));
  expect(openApp).toHaveBeenCalledWith("Settings", "settings://integrations?connect=gmail");
  expect(service).not.toHaveBeenCalled();
  view.unmount();
  vi.stubGlobal("MatrixOS", { ...bridge, integrations: async () => [
    { service: "microsoft_outlook", account_label: "Work", status: "active" },
  ] });
  render(<App />);
  expect(await screen.findByText("Outlook mail is coming soon")).toBeTruthy();
  expect(service).not.toHaveBeenCalled();
});

it("computes home counts from synced Gmail summaries and drafts Rabbit output as a reviewable proposal", async () => {
  const { bridge, service } = installBridge(true);
  bridge.capabilities = async () => ({ version: 1, integrations: true, ai: true });
  const generate = vi.fn(async () => ({ text: "Hello from a rabbit." }));
  vi.stubGlobal("MatrixOS", { ...bridge, ai: { generate } });
  render(<App />);
  await screen.findByRole("grid");
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  const home = screen.getByRole("region", { name: "Mail home" });
  expect(within(home).getByText("Based on the last 25 conversations.")).toBeTruthy();
  expect(within(home).getByRole("heading", { name: "Needs reply 25" })).toBeTruthy();
  expect(generate).not.toHaveBeenCalled();
  fireEvent.change(await within(home).findByRole("textbox", { name: "Ask a rabbit to draft" }), { target: { value: "Write a short thank-you" } });
  fireEvent.click(within(home).getByRole("button", { name: "Draft it" }));
  expect(await screen.findByText("Inserted by Assistant")).toBeTruthy();
  expect(generate).toHaveBeenCalledOnce();
  expect(service.mock.calls.some(([, action]) => action === "send_draft")).toBe(false);
});

it("reports Reconnecting at 800 ms and Offline at five seconds of a pending inbox refresh", async () => {
  const { service } = installBridge(true);
  render(<App />);
  await screen.findByText(/Up to date/);
  const request = service.getMockImplementation()!;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  service.mockImplementation(async (...args) => {
    if (args[1] === "list_threads_query") await pending;
    return request(...args);
  });
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(4200); });
    expect(screen.getByText("Offline")).toBeTruthy();
    await act(async () => { release(); });
    expect(screen.getByText(/Up to date/)).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});
