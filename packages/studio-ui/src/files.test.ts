import { Folder, House, List, Server, LayoutGrid } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FileRow, IconSegmented, NavRow, ViaChip } from "./components/files";

// Files / Browser / Office parts: the states people see (selected, pressed) reach the markup that
// assistive tech and the CSS read, so a regression that drops them shows here.
describe("studio-ui files parts", () => {
  it("marks the selected nav row as current and leaves the rest unmarked", () => {
    const on = renderToStaticMarkup(createElement(NavRow, { label: "Home", icon: House, selected: true }));
    const off = renderToStaticMarkup(createElement(NavRow, { label: "Home", icon: House }));
    expect(on).toContain('aria-current="true"');
    expect(on).toContain("text-text-primary");
    expect(off).not.toContain("aria-current");
    expect(off).toContain("text-text-muted");
  });

  it("exposes the view switcher as a radio group with one checked, focusable segment", () => {
    const html = renderToStaticMarkup(createElement(IconSegmented, {
      label: "View", value: "list", onChange: () => undefined,
      options: [{ value: "icons", label: "Icons", icon: LayoutGrid }, { value: "list", label: "List", icon: List }],
    }));
    expect(html).toContain('role="radiogroup"');
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*tabindex="0"|tabindex="0"[^>]*aria-checked="true"/);
  });

  it("renders one cell per column and reports selection on file rows", () => {
    const columns = [{ id: "kind", label: "Kind", width: 90 }, { id: "size", label: "Size", width: 70 }];
    const html = renderToStaticMarkup(createElement(FileRow, { icon: Folder, name: "docs", columns, cells: ["Folder", "—"], selected: true }));
    expect(html.match(/role="gridcell"/g)).toHaveLength(3);
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain("Folder");
  });

  it("labels the via chip with the routing computer", () => {
    expect(renderToStaticMarkup(createElement(ViaChip, { icon: Server, label: "via build-server" }))).toContain("via build-server");
  });
});
