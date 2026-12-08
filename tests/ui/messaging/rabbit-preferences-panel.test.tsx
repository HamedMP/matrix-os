// @vitest-environment jsdom
/**
 * Spec 2795 R-U1/R-U2 (Figma 41.1, 3g.3). Outcomes: voice notes, message first with quiet hours and
 * quiet hours save with the server revision; quiet hours hide when message first is off;
 * a conflict shows the latest values and says so.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RabbitPreferencesPanel } from "../../../packages/ui/src/messaging/RabbitPreferencesPanel";
import { createMessagingClient, MessagingRequestError, type MessagingTransport } from "../../../packages/ui/src/messaging/messaging-client";
import { choose, stubPointerCapture } from "./select-helper";

afterEach(cleanup);
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const prefs = (overrides: object = {}) => ({ voiceReplies: true, messageFirst: true, askBeforeActing: true, quietStart: "22:00", quietEnd: "08:00", timezone: "Europe/Berlin", revision: 3, ...overrides });

stubPointerCapture();

describe("RabbitPreferencesPanel", () => {
  it("withholds the approval control until both channel workers can enforce it", async () => {
    const t: MessagingTransport = { get: vi.fn(async () => prefs()), put: vi.fn(), post: vi.fn(), delete: vi.fn() };
    render(<RabbitPreferencesPanel client={createMessagingClient(t)} />);
    await flush();
    expect(screen.getByRole("switch", { name: "Matrix can message first" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Ask before acting on messages" })).toBeNull();
  });

  it("toggles message first at once, saves with the revision and hides quiet hours when off", async () => {
    let release!: (value: unknown) => void;
    const t: MessagingTransport = { get: vi.fn(async () => prefs()), put: vi.fn(() => new Promise((resolve) => { release = resolve; })), post: vi.fn(), delete: vi.fn() };
    render(<RabbitPreferencesPanel client={createMessagingClient(t)} />);
    await flush();
    expect(screen.getByLabelText("Quiet hours start")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Matrix can message first" }));
    expect(screen.getByRole("switch", { name: "Matrix can message first" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByLabelText("Quiet hours start")).toBeNull();
    expect(t.put).toHaveBeenCalledWith("/api/messaging/rabbit/preferences", expect.objectContaining({ messageFirst: false, baseRevision: 3, timezone: "Europe/Berlin" }));
    // The request must pass the server's strict update schema (no `revision`).
    const { RabbitPreferencesUpdateSchema } = await import("@matrix-os/contracts");
    expect(RabbitPreferencesUpdateSchema.safeParse((t.put as ReturnType<typeof vi.fn>).mock.calls[0]![1]).success).toBe(true);
    await act(async () => { release(prefs({ messageFirst: false, revision: 4 })); });
  });

  it("shows the latest values after a conflict", async () => {
    let current = prefs();
    const t: MessagingTransport = { get: vi.fn(async () => current), put: vi.fn(async () => { current = prefs({ quietStart: "21:00", revision: 9 }); throw new MessagingRequestError(409); }), post: vi.fn(), delete: vi.fn() };
    render(<RabbitPreferencesPanel client={createMessagingClient(t)} />);
    await flush();
    await choose("Quiet hours start", "23:00");
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Changed elsewhere");
    expect(screen.getByRole("combobox", { name: "Quiet hours start" }).textContent).toContain("21:00");
  });
});
