// @vitest-environment jsdom
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@matrix-os/contracts/notifications";
import { NotificationSettingsPanel, type NotificationSettingsClient } from "../../packages/ui/src/notifications/NotificationSettingsPanel";

const device = { deviceId: "notification_test_device", surface: "electron", label: "Office Mac", enabled: true,
  permission: "granted", appVersion: "1.0", lastSeenAt: "2026-12-01T10:00:00.000Z" } as const;

function fixture() {
  const draft = structuredClone(DEFAULT_NOTIFICATION_PREFERENCES);
  const api = {
    getPreferences: vi.fn<NotificationSettingsClient["getPreferences"]>().mockResolvedValue(draft),
    putPreferences: vi.fn<NotificationSettingsClient["putPreferences"]>(),
    listDevices: vi.fn<NotificationSettingsClient["listDevices"]>().mockResolvedValue([device]),
    patchDevice: vi.fn<NotificationSettingsClient["patchDevice"]>().mockResolvedValue({ ...device, enabled: false }),
    sendTest: vi.fn<NotificationSettingsClient["sendTest"]>().mockResolvedValue({ delivered: true, channel: "electron" }),
  };
  return { api, draft };
}

describe("computer notification settings", () => {
  it("uses the current shared revision, preserves edits on conflict and reapplies only changed settings", async () => {
    const { api, draft } = fixture();
    const latest = { ...draft, revision: 6, content: { ...draft.content, sound: false } };
    api.putPreferences.mockResolvedValueOnce({ status: "conflict" })
      .mockImplementation(async (_signal, settings) => ({ status: "saved", preferences: { ...settings, revision: 7 } }));
    render(<NotificationSettingsPanel client={api} />);
    const approvals = await screen.findByRole("checkbox", { name: "Task needs approval" });
    fireEvent.click(approvals);
    api.getPreferences.mockResolvedValue(latest);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(screen.getByRole("alert").textContent).toContain("Your edits");
    expect((approvals as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    await waitFor(() => expect(api.putPreferences).toHaveBeenLastCalledWith(expect.any(AbortSignal), {
      ...latest, events: { ...latest.events, approval: false },
    }));
    expect(await screen.findByText("Changes saved.")).toBeTruthy();
  });

  it("exposes row descriptions separately from the control labels", async () => {
    const { api } = fixture();
    render(<NotificationSettingsPanel client={api} />);

    const previews = await screen.findByRole("checkbox", {
      name: "Show previews", description: "Include chat titles and text in notifications", exact: true,
    });
    const deviceAlerts = await screen.findByRole("checkbox", {
      name: "Enable alerts on Office Mac", description: "Allowed", exact: true,
    });
    expect((previews as HTMLInputElement).checked).toBe(false);
    expect((deviceAlerts as HTMLInputElement).checked).toBe(true);
  });

  it("displays device permission and an acknowledged test before accepting the separate enablement patch", async () => {
    const { api } = fixture();
    render(<NotificationSettingsPanel client={api} />);
    const enabled = await screen.findByRole("checkbox", { name: "Enable alerts on Office Mac" });
    expect(screen.getByText("Allowed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send a test notification" }));
    expect(await screen.findByText("Test notification displayed.")).toBeTruthy();
    fireEvent.click(enabled);
    await waitFor(() => expect((enabled as HTMLInputElement).checked).toBe(false));
    expect(api.patchDevice).toHaveBeenCalledWith(expect.any(AbortSignal), device.deviceId, { enabled: false });
  });
});
