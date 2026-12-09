// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingsRegistry, visibleSettingsPages } from "../../../packages/ui/src/settings/registry";
import { SettingsRegistryNav } from "../../../packages/ui/src/settings/SettingsFrame";
import { settingsFlagCapability, useSettingsFlagReader } from "../../../packages/ui/src/settings/settings-flags";

// Request from WS-7 (HIGH, fail closed). User outcome: a Settings page behind
// a flag that is off, unknown or still unresolved is not listed. Faults
// caught: an unknown flag read as on, `all` turning on a kill switch, a
// PostHog error or timeout leaving a page visible, the registry default
// listing flagged pages.
afterEach(() => { cleanup(); vi.useRealTimers(); });

const icon = () => null;
const load = async () => () => null;

function registryWith() {
  const registry = createSettingsRegistry();
  registry.register({ id: "agents", group: "ai", label: "Agents", icon, load });
  registry.register({ id: "brain", group: "ai", label: "Brain", icon, load, flag: "studio_v2_brain" });
  registry.register({ id: "mystery", group: "ai", label: "Mystery", icon, load, flag: "not_a_real_flag" });
  return registry;
}

function Host({ registry, source, raw }: { registry: ReturnType<typeof createSettingsRegistry>; source?: Parameters<typeof useSettingsFlagReader>[0]["source"]; raw: string }) {
  const flagOn = useSettingsFlagReader({ registry, source, raw, local: {} });
  return <SettingsRegistryNav registry={registry} activeId="agents" onNavigate={() => undefined} flagOn={flagOn} />;
}

describe("Settings flags fail closed", () => {
  it("lists no flagged page by default", () => {
    expect(visibleSettingsPages(registryWith().list()).map((page) => page.id)).toEqual(["agents"]);
  });

  it("reads capability with the MATRIX_FLAGS rules", () => {
    expect(settingsFlagCapability("studio_v2_brain", "studio_v2,studio_v2_brain")).toBe(true);
    expect(settingsFlagCapability("studio_v2_brain", "studio_v2_brain")).toBe(false);
    expect(settingsFlagCapability("studio_v2_brain", "all")).toBe(true);
    expect(settingsFlagCapability("studio_v2_brain", "all,-studio_v2_brain")).toBe(false);
    expect(settingsFlagCapability("studio_v2_kill", "all")).toBe(false);
    expect(settingsFlagCapability("studio_v2_brain", undefined)).toBe(false);
    expect(settingsFlagCapability("Bad Flag!", "all")).toBe(false);
  });

  it("hides an off flag and an unknown flag; shows a flag with capability and rollout on", async () => {
    const listeners = new Map<string, (enabled: boolean | undefined) => void>();
    const source = { subscribe: vi.fn((key: string, listener: (enabled: boolean | undefined) => void) => { listeners.set(key, listener); return () => undefined; }) };
    render(<Host registry={registryWith()} source={source} raw="all" />);
    expect(screen.queryByRole("button", { name: "Brain" })).toBeNull();
    expect(source.subscribe).toHaveBeenCalledWith("studio-v2-brain", expect.any(Function));
    await act(async () => { listeners.get("studio-v2-brain")!(true); listeners.get("not-a-real-flag")?.(true); });
    expect(screen.getByRole("button", { name: "Brain" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mystery" })).toBeNull();
    await act(async () => { listeners.get("studio-v2-brain")!(false); });
    expect(screen.queryByRole("button", { name: "Brain" })).toBeNull();
  });

  it("keeps a page hidden when PostHog errors or never answers", async () => {
    vi.useFakeTimers();
    const erroring = { subscribe: (_key: string, listener: (enabled: boolean | undefined) => void) => { listener(undefined); return () => undefined; } };
    const { unmount } = render(<Host registry={registryWith()} source={erroring} raw="all" />);
    expect(screen.queryByRole("button", { name: "Brain" })).toBeNull();
    unmount();
    const silent = { subscribe: () => () => undefined };
    render(<Host registry={registryWith()} source={silent} raw="all" />);
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(screen.queryByRole("button", { name: "Brain" })).toBeNull();
  });

  it("lets the capability decide only when the build has no PostHog", () => {
    render(<Host registry={registryWith()} raw="studio_v2,studio_v2_brain" />);
    expect(screen.getByRole("button", { name: "Brain" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mystery" })).toBeNull();
  });
});
