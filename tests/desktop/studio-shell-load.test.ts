import { describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string, payload: { key?: string; value?: unknown }) => {
    if (channel === "state:get") return { value: await stored.value };
    if (channel === "state:set") stored.value = payload.value;
    return { value: null };
  }),
  onEvent: vi.fn(() => () => {}),
}));

import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";

describe("Electron Studio prefs load", () => {
  it("coalesces layout edits across the saved read while forgetting the previous visit", async () => {
    const saved = Promise.withResolvers<unknown>();
    stored.value = saved.promise;
    const load = useStudioShell.getState().load();
    expect(useStudioShell.getState().load()).toBe(load);
    const previous = { ...useStudioShell.getState().layout, sidebarWidth: 387, sidebarCollapsed: true };
    useStudioShell.getState().setLayout({ paneSplit: 0.62 });
    // The operator returns its value asynchronously, including closing over the older saved edition.
    saved.resolve({ version: 1, active: true, lastNonStudioView: "desktop", layout: previous });
    await load;
    const layout = { ...previous, paneSplit: 0.62 };
    expect(useStudioShell.getState()).toMatchObject({ hydrated: true, active: false, layout });
    useStudioShell.getState().flush();
    expect(stored.value).toMatchObject({ active: false, layout });
  });
});
