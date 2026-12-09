// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SimulatorPreview } from "../../desktop/src/renderer/src/features/devices/LocalSimulatorPreview";

afterEach(cleanup);

it("keeps the previous frame visible during refresh and retries transient contention", async () => {
  const device = { id: "00000000-0000-4000-8000-000000000001", name: "iPhone 17", os: "iOS 26" };
  const source = {
    list: vi.fn(async () => ({ status: "ready" as const, devices: [device] })),
    capture: vi.fn().mockResolvedValueOnce({ status: "ready", image: "data:image/png;base64,first" })
      .mockResolvedValueOnce({ status: "busy" }).mockResolvedValue({ status: "ready", image: "data:image/png;base64,next" }),
  };
  render(<SimulatorPreview active source={source} />);
  const frame = await screen.findByRole("img", { name: /iPhone 17/ });
  expect(screen.getByText("Simulator · This Mac")).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh simulator" })); });
  expect(frame.getAttribute("src")).toContain("first");
  await vi.waitFor(() => expect(frame.getAttribute("src")).toContain("next"), { timeout: 2500 });
});

it("explains the Linux unavailable state without trying to capture", async () => {
  const source = { list: vi.fn(async () => ({ status: "unsupported" as const })), capture: vi.fn() };
  render(<SimulatorPreview active source={source} />);
  expect(await screen.findByText(/iOS Simulator requires a Mac with Xcode/)).toBeTruthy();
  expect(source.capture).not.toHaveBeenCalled();
});

it("discards a late simulator image when the panel is hidden and reopens with a fresh inventory", async () => {
  const device = { id: "00000000-0000-4000-8000-000000000001", name: "iPhone 17", os: "iOS 26" };
  const frame = Promise.withResolvers<{ status: "ready"; image: string }>();
  const source = { list: vi.fn(async () => ({ status: "ready" as const, devices: [device] })), capture: vi.fn(() => frame.promise) };
  const view = render(<SimulatorPreview active source={source} />);
  await screen.findByLabelText("Simulator device");
  expect(source.capture).toHaveBeenCalledWith(device.id);
  view.rerender(<SimulatorPreview active={false} source={source} />);
  await act(async () => frame.resolve({ status: "ready", image: "data:image/png;base64,iVBORw0KGgo=" }));
  expect(screen.queryByRole("img")).toBeNull();
  view.rerender(<SimulatorPreview active source={source} />);
  expect(await screen.findByRole("img", { name: "iPhone 17 simulator screen" })).toBeTruthy();
  expect(source.list).toHaveBeenCalledTimes(2);
});
