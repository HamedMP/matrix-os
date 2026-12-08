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

function installBridge(enabled = false, beforeSave?: () => Promise<void>) {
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
      case "list_threads_query": return { data: { threads: Array.from({ length: 25 }, (_, i) => ({ id: `t${i}` })) } };
      case "get_thread": {
        const messages = input.format === "full" ? [GMAIL_MESSAGE_A1_FULL] : GMAIL_THREAD_A_SUMMARY.messages;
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
