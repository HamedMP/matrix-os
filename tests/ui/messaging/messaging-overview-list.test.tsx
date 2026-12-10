// @vitest-environment jsdom
/**
 * Spec 2795 C1 / R-U1, Figma 3g.3 and 41.1. Outcomes: each channel row loads on its own and one
 * failing row never blanks the page; "Connected" appears only for a verified link; rows go stale
 * after 5 minutes; the WhatsApp panel shows the code to send first with a wa.me link, expires it
 * 5 s early, refuses non-EEA numbers with a Telegram pointer, and unlinks only after a 5 s undo.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RabbitConnectionStatus } from "@matrix-os/contracts";
import { MessagingOverviewList, whatsAppRowDetail, STALE_AFTER_MS } from "../../../packages/ui/src/messaging/MessagingOverviewList";
import { RabbitChannelPanel, remainingLabel, UNLINK_UNDO_MS } from "../../../packages/ui/src/messaging/RabbitChannelPanel";
import { createMessagingClient, MessagingRequestError, type MessagingTransport } from "../../../packages/ui/src/messaging/messaging-client";
import { TelegramChannelPanel } from "../../../packages/ui/src/messaging/TelegramChannelPanel";

afterEach(() => { cleanup(); vi.useRealTimers(); });
const at = "2026-12-08T02:00:00.000Z";
const connectionId = "10000000-0000-4000-8000-000000000001";
const status = (overrides: Partial<RabbitConnectionStatus> = {}): RabbitConnectionStatus =>
  ({ channel: "whatsapp", state: "not_linked", maskedHandle: null, expiresAt: null, region: "eea_only", checkedAt: at, ...overrides });
function transport(handlers: Partial<Record<"whatsapp" | "workspaces" | "telegram", () => unknown>>, post?: (body: unknown, path: string) => unknown, del?: () => void): MessagingTransport {
  return {
    get: vi.fn(async (path: string) => {
      const resource = path.replace(/\?include=approval-delivery$/, "");
      const handler = resource === "/api/messaging/rabbit/whatsapp" ? handlers.whatsapp : path === "/api/slack/workspaces" ? handlers.workspaces
        : resource === "/api/messaging/rabbit/telegram" ? handlers.telegram ?? (() => ({ ...status(), channel: "telegram", region: "everywhere" }))
        : path === "/api/messaging/rabbit/preferences" ? () => ({ voiceReplies: true, messageFirst: true, askBeforeActing: true, quietStart: "22:00", quietEnd: "08:00", timezone: "Europe/Berlin", revision: 1 }) : undefined;
      if (!handler) throw new MessagingRequestError(404);
      return handler();
    }),
    put: vi.fn(),
    post: vi.fn(async (path: string, body: unknown) => post?.(body, path)),
    delete: vi.fn(async () => { del?.(); }),
  };
}
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("MessagingOverviewList (3g.3)", () => {
  it("keeps every row when one channel fails and shows Connected only for a verified link", async () => {
    const t = transport({ whatsapp: () => status({ state: "linked", maskedHandle: "+49 •••• 2210" }), workspaces: () => { throw new MessagingRequestError(500); } });
    render(<MessagingOverviewList client={createMessagingClient(t)} computerName="Main computer" />);
    await flush();
    expect(screen.getByText("Talk to Matrix from other apps. Messages run on Main computer.")).toBeTruthy();
    expect(screen.getByText("Linked to +49 •••• 2210")).toBeTruthy();
    expect(screen.getAllByText("Connected")).toHaveLength(1);
    expect(screen.getByText("Status unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    for (const name of ["Telegram", "WhatsApp", "Slack", "Your chat apps"]) expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByText(/Discord/)).toBeNull();
    // The bot handle is per deployment; the overview never hardcodes one (Codex P3).
    expect(screen.getByText("Talk to Matrix on Telegram, from anywhere")).toBeTruthy();
    expect(screen.queryByText(/@matrix_os_bot/)).toBeNull();
  });

  it("never says Connected while linking, and marks data stale after 5 minutes", () => {
    const linking = whatsAppRowDetail({ state: "ready", value: status({ state: "linking" }), checkedAt: 0 });
    expect(linking.badge).toBeUndefined();
    expect(linking.detail).toBe("Waiting for your code on WhatsApp");
    expect(STALE_AFTER_MS).toBe(300_000);
  });

  it("opens the WhatsApp panel from Connect and closes it from the same control", async () => {
    render(<MessagingOverviewList client={createMessagingClient(transport({ whatsapp: () => status(), workspaces: () => ({ workspaces: [] }) }))} />);
    await flush();
    const connect = screen.getByRole("button", { name: "Connect WhatsApp" });
    fireEvent.click(connect);
    await flush();
    expect(screen.getByLabelText("Phone number")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect WhatsApp" }));
    expect(screen.queryByLabelText("Phone number")).toBeNull();
  });
});

describe("RabbitChannelPanel (41.1)", () => {
  it.each(["whatsapp","telegram"] as const)("shows confirmed approval notice failure in the linked %s panel", async channel => {
    const linked = () => status({ channel, state:"linked", connectionId, maskedHandle:"Linked", approvalNoticeUndelivered:true });
    const t = transport({ [channel]: linked });
    const Panel = channel === "whatsapp" ? RabbitChannelPanel : TelegramChannelPanel;
    render(<Panel client={createMessagingClient(t)} />);
    expect(await screen.findByText(/approval notice could not be delivered/i)).toBeTruthy();
    expect(t.get).toHaveBeenCalledWith(`/api/messaging/rabbit/${channel}?include=approval-delivery`);
  });

  beforeEach(() => { Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } }); });

  it("shows the code to send first with a prefilled wa.me link, and never sends anything itself", async () => {
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    const t = transport({ whatsapp: () => status() }, () => ({ channel: "whatsapp", code: "K7Q-4MD", expiresAt, deepLink: "https://wa.me/4930123456?text=K7Q-4MD" }));
    render(<RabbitChannelPanel client={createMessagingClient(t)} />);
    await flush();
    fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "+49 151 1234 2210" } });
    fireEvent.click(screen.getByRole("button", { name: "Get code" }));
    await flush();
    expect(t.post).toHaveBeenCalledWith("/api/messaging/rabbit/whatsapp/link", { phone: "+49 151 1234 2210" });
    expect(screen.getByText(/Send K7Q-4MD to the Matrix WhatsApp number\. Expires in 10 minutes\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open WhatsApp" }).getAttribute("href")).toBe("https://wa.me/4930123456?text=K7Q-4MD");
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("K7Q-4MD");
  });

  it("refuses a non-EEA number with a Telegram pointer", async () => {
    const t = transport({ whatsapp: () => status() }, () => { throw new MessagingRequestError(403); });
    render(<RabbitChannelPanel client={createMessagingClient(t)} />);
    await flush();
    fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "+1 415 555 0100" } });
    fireEvent.click(screen.getByRole("button", { name: "Get code" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("use Telegram instead");
  });

  it("shows Expired 5 s before the server's expiry", () => {
    const now = Date.parse(at);
    expect(remainingLabel(new Date(now + 6_000).toISOString(), now)).toBe("Expires in under a minute");
    expect(remainingLabel(new Date(now + 5_000).toISOString(), now)).toBeNull();
  });

  it("unlinks only after the 5 s undo, and Undo cancels it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const removed = vi.fn();
    const t = transport({ whatsapp: () => status({ state: "linked", maskedHandle: "+49 •••• 2210", connectionId }) }, undefined, removed);
    render(<RabbitChannelPanel client={createMessagingClient(t)} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await act(async () => { vi.advanceTimersByTime(UNLINK_UNDO_MS + 100); });
    expect(removed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    await act(async () => { vi.advanceTimersByTime(UNLINK_UNDO_MS - 100); });
    expect(removed).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(removed).toHaveBeenCalledTimes(1);
    expect(t.delete).toHaveBeenCalledWith(`/api/messaging/rabbit/whatsapp/connection?connectionId=${connectionId}`);
  });

  it("still unlinks when the panel closes during the undo window (Greptile #4145)", async () => {
    const removed = vi.fn();
    const t = transport({ whatsapp: () => status({ state: "linked", maskedHandle: "+49 •••• 2210", connectionId }) }, undefined, removed);
    const view = render(<RabbitChannelPanel client={createMessagingClient(t)} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    view.unmount();
    await vi.waitFor(() => expect(t.delete).toHaveBeenCalledWith(`/api/messaging/rabbit/whatsapp/connection?connectionId=${connectionId}`));
  });
});

describe("TelegramChannelPanel (41.4)", () => {
  it("links only after the owner confirms the account that pressed Start", async () => {
    let current: RabbitConnectionStatus = { ...status(), channel: "telegram", region: "everywhere" };
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    const t = transport({ telegram: () => current }, (_body, path) => {
      if (path.endsWith("/link")) { current = { ...current, state: "linking", expiresAt }; return { channel: "telegram", code: "abcdefgh2345", expiresAt, deepLink: "https://t.me/matrix_os_bot?start=abcdefgh2345" }; }
      current = { ...current, state: "linked", maskedHandle: "@hamed", pendingLinkId: null };
      return { linked: true };
    });
    render(<TelegramChannelPanel client={createMessagingClient(t)} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Get link" }));
    await flush();
    expect(screen.getByRole("link", { name: "Open Telegram" }).getAttribute("href")).toBe("https://t.me/matrix_os_bot?start=abcdefgh2345");
    current = { ...current, state: "confirm", maskedHandle: "@hamed", pendingLinkId: "6f1c2a52-6a7e-4b67-9c1f-0f3a7b0d8e11" };
    cleanup();
    render(<TelegramChannelPanel client={createMessagingClient(t)} />);
    await flush();
    expect(screen.getByText("Link @hamed?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await flush();
    expect(t.post).toHaveBeenLastCalledWith("/api/messaging/rabbit/telegram/link/6f1c2a52-6a7e-4b67-9c1f-0f3a7b0d8e11/confirm", {});
    expect(screen.getByText("@hamed")).toBeTruthy();
  });
});
