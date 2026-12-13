// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { studioScopeToken, TabBar } from "@matrix-os/ui/studio";
import { desktopTabViews } from "../../desktop/src/renderer/src/features/studio/desktop-tab-views";
import { webTabViews } from "../../shell/src/components/studio/web-studio-model";

const title = "Private release Space";
const id = "space-window";
const computer = { name: "Main", kind: "matrix", connection: "connected" } as const;
const ref = { kind: "builtin", computerId: "local", path: "__space__", params: { space: studioScopeToken("user:fe34e9de-c642-4d97-a30b-12075d85f104") } } as const;
const web = { x: 0, y: 0, width: 100, height: 100, minimized: false, zIndex: 1 };

afterEach(cleanup);

it.each([
  ["Web", () => webTabViews([{ ...web, id, title, path: ref.path, studioBuiltinRef: ref }, { ...web, id: "settings", title: "Settings", path: "__settings__" }], computer)],
  ["Electron", () => desktopTabViews([{ id, title, kind: "studio", closable: true, studioRef: ref }, { id: "settings", title: "Settings", kind: "settings", closable: true }], computer)],
] as const)("keeps the %s Space title and close metadata inside the replay block", (_surface, tabs) => {
  const onActivate = vi.fn();
  const onClose = vi.fn();
  render(<TabBar tabs={tabs()} activeId={id} onActivate={onActivate} onClose={onClose} />);
  const tab = screen.getByRole("tab", { name: /^Private release Space/ });
  const close = screen.getByRole("button", { name: `Close ${title}` });
  const tooltipAnchor = screen.getByTitle(`${title} · Main`);
  expect(tab).toHaveAttribute("id", `st-tab-${id}`);
  expect(tab.closest(".ph-no-capture")).toBe(tooltipAnchor);
  expect(close.closest(".ph-no-capture")).toBe(tooltipAnchor);
  expect(screen.getByRole("tab", { name: /^Settings/ }).closest(".ph-no-capture")).toBeNull();
  fireEvent.click(tab);
  fireEvent.click(close);
  expect(onActivate).toHaveBeenCalledWith(id);
  expect(onClose).toHaveBeenCalledWith(id);
});
