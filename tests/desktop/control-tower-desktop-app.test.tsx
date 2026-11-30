// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopAnalyticsDetailSchema } from "@desktop/shared/desktop-analytics";
import { analyticsKindForTab, FIXED_APP_ANALYTICS_KINDS } from "@desktop/renderer/src/features/desktop-shell/desktop-app-analytics";
import { nativeTabOsViewPath } from "@desktop/renderer/src/features/desktop-shell/native-os-view-persistence";
import { TabPane } from "@desktop/renderer/src/features/mission-control/TabContent";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import type { Tab } from "@desktop/renderer/src/stores/tabs";

const controlTower = vi.hoisted(() => vi.fn((props: { active?: boolean; onOpenComputer?: (employee: { runtimeSlot: string }) => void }) => (
  <button type="button" data-active={String(props.active)} onClick={() => props.onOpenComputer?.({ runtimeSlot: "factory-ada" })}>Shared Control Tower</button>
)));
vi.mock("@desktop/renderer/src/features/control-tower/DesktopControlTower", () => ({ DesktopControlTower: controlTower }));

const TAB: Tab = { id: "ct", kind: "control-tower", title: "Control Tower", closable: true };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useConnection.setState(useConnection.getInitialState(), true);
});

// Fault detected: an Electron Desktop Control Tower tab renders nothing, loses its
// window across restarts, or reports under another app's analytics category.
describe("Electron Desktop Control Tower tab", () => {
  it("mounts the shared Control Tower and follows tab visibility", () => {
    const view = render(<TabPane tab={TAB} active visible />);
    expect(screen.getByRole("button", { name: "Shared Control Tower" }).getAttribute("data-active")).toBe("true");
    view.rerender(<TabPane tab={TAB} active visible={false} />);
    expect(screen.getByRole("button", { name: "Shared Control Tower" }).getAttribute("data-active")).toBe("false");
  });

  it("opens an employee's computer by switching to its runtime", () => {
    const selectRuntime = vi.fn(async () => undefined);
    useConnection.setState({ selectRuntime });
    render(<TabPane tab={TAB} active />);
    fireEvent.click(screen.getByRole("button", { name: "Shared Control Tower" }));
    expect(selectRuntime).toHaveBeenCalledWith("factory-ada");
  });

  it("restores through the canonical built-in path", () => {
    expect(nativeTabOsViewPath(TAB, [])).toBe("__control-tower__");
  });

  it("reports its own analytics kind for launch and tab lifecycle events", () => {
    expect(FIXED_APP_ANALYTICS_KINDS["control-tower"]).toBe("control_tower");
    expect(analyticsKindForTab(TAB)).toBe("control_tower");
    expect(DesktopAnalyticsDetailSchema.safeParse({ name: "desktop_app_opened", appKind: "control_tower" }).success).toBe(true);
  });
});
