// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import OnboardingWidgetHost from "@desktop/renderer/src/features/onboarding-widget/OnboardingWidgetHost";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";

vi.mock("@matrix-os/ui", async (original) => ({
  ...await original<typeof import("@matrix-os/ui")>(),
  OnboardingWidget: () => <div data-testid="legacy-onboarding-widget" />,
}));

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
  useStudioShell.setState(useStudioShell.getInitialState(), true);
  useDesktopStudioGate.setState(useDesktopStudioGate.getInitialState(), true);
});

it("keeps the legacy widget out of Studio and restores it in Desktop", async () => {
  useConnection.setState({ status: "signed-in", handle: "example", api: { get: vi.fn() } as never });
  useDesktopStudioGate.setState({ shell: true });
  useStudioShell.setState({ active: true, hydrated: true });
  await act(async () => { render(<OnboardingWidgetHost />); });

  expect(screen.queryByTestId("legacy-onboarding-widget")).toBeNull();

  await act(async () => useStudioShell.setState({ active: false }));
  expect(screen.getByTestId("legacy-onboarding-widget")).toBeTruthy();

  act(() => useStudioShell.setState({ active: true }));
  expect(screen.queryByTestId("legacy-onboarding-widget")).toBeNull();

  await act(async () => useDesktopStudioGate.setState({ shell: false }));
  expect(screen.getByTestId("legacy-onboarding-widget")).toBeTruthy();
});
