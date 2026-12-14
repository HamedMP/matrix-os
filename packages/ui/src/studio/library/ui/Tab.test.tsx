// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { TabStrip, type TabItem } from "./Tab";

test("both strips use the same accessible tab, close and pin controls", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const calls = vi.fn();
  const tab: TabItem = { id: "hotfix", title: "hotfix", label: "Project · hotfix", selected: true,
    preview: true, pinned: true, onSelect: () => calls("view"), onClose: () => calls("close") };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<>
      <TabStrip label="Open places" items={[tab]} modifier="⌘" hintKind="place" showHints onMoveTab={() => undefined} />
      <TabStrip label="Session tabs" items={[{ ...tab, label: "Terminal · hotfix" }]} modifier="⌥" hintKind="session"
        orientation="vertical" showHints onMoveTab={() => undefined} />
    </>));
    for (const strip of host.querySelectorAll("nav")) {
      const current = strip.querySelector<HTMLButtonElement>('[aria-current="page"]');
      expect(current?.getAttribute("aria-description")).toBe("Preview. Click to keep this tab open.");
      expect(strip.querySelector('[aria-label="Pinned"]')).toBeTruthy();
      expect(strip.querySelector(".st-lib-tab-number")?.textContent).toBe("1");
      expect(current?.id).toBeTruthy();
      act(() => current?.click());
      act(() => strip.querySelector<HTMLButtonElement>('[aria-label="Close hotfix"]')?.click());
    }
    expect(calls.mock.calls).toEqual([["view"], ["close"], ["view"], ["close"]]);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
