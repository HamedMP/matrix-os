// @vitest-environment jsdom
// Spec 2797 → Catalog (Code and system): terminal, code, diff, files.tree,
// worktree.list, preview, integration.card and usage.meter. Faults caught:
// terminal escape sequences reaching the page, code or diff text rendered as
// markup, diff counts that disagree with the diff, a tree that cannot be
// collapsed or opens folders as files, a preview link to an unsafe scheme, a
// usage figure that is not the bound one.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}, children?: React.ReactNode[]) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const view = render(
    <BlockView definition={definition} node={node} data={data} status="ready" width={720} onEvent={onEvent}>
      {children}
    </BlockView>,
  );
  return { onEvent, ...view };
}

describe("terminal", () => {
  it("shows output as plain text with escape sequences removed, keeping the last lines", () => {
    show({ id: "n_te", type: "terminal", props: { title: "recipe-box", lines: 2 } }, { output: "\u001b[32m✓ parse-recipe\u001b[0m\nline two\n<img src=x onerror=alert(1)>\u0007" });
    const log = screen.getByRole("log");
    expect(log.textContent).toBe("line two\n<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });

  it("accepts output frames and opens the real terminal through its action", () => {
    const { onEvent } = show({ id: "n_te", type: "terminal", actions: { open: { op: "view.open" } } }, { output: [{ data: "a\n" }, { data: "b" }] });
    expect(screen.getByRole("log").textContent).toBe("a\nb");
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(onEvent).toHaveBeenCalledWith("open", {});
  });
});

describe("code", () => {
  it("numbers each line and renders source as text", () => {
    show({ id: "n_co", type: "code" }, { code: "const a = 1;\n<script>alert(1)</script>", path: "lib/a.ts" });
    expect(screen.getByRole("figure", { name: "lib/a.ts" })).toBeTruthy();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByText("<script>alert(1)</script>")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });
});

describe("diff", () => {
  const diff = ["--- a/app/page.tsx", "+++ b/app/page.tsx", "@@ -14,4 +14,5 @@", " <form>", "-  <input name=\"title\" />", "+  <input name=\"link\" />", "+  <button>Import</button>", " </form>"].join("\n");

  it("counts changes from the diff and marks each line", () => {
    show({ id: "n_di", type: "diff" }, { diff });
    expect(screen.getByRole("figure").getAttribute("aria-label")).toBe("app/page.tsx: 2 added, 1 removed");
    const rows = screen.getAllByRole("row");
    expect(rows.map((row) => row.getAttribute("data-change"))).toEqual(["context", "removed", "added", "added", "context"]);
    expect(rows[2]!.textContent).toContain("15");
  });
});

describe("files.tree", () => {
  const tree = { name: "recipe-box", children: [{ name: "app", children: [{ name: "page.tsx", status: "changed" }] }, { name: "matrix.json" }] };

  it("is a tree that collapses folders and opens files by path", () => {
    const { onEvent } = show({ id: "n_ft", type: "files.tree", actions: { open: { op: "view.open" } } }, { tree });
    expect(screen.getByRole("tree")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "page.tsx" }));
    expect(onEvent).toHaveBeenCalledWith("open", { path: "recipe-box/app/page.tsx" });
    const folder = screen.getByRole("treeitem", { name: "app" });
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(folder).getAllByRole("button")[0]!);
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "page.tsx" })).toBeNull();
  });
});

describe("worktree.list", () => {
  it("shows each worktree's change counts from data and offers review", () => {
    const { onEvent } = show(
      { id: "n_wt", type: "worktree.list", actions: { review: { op: "view.open" } } },
      { rows: [{ id: "w1", name: "feat-import", summary: "Builder · 3 commits", added: 84, removed: 12 }, { id: "w2", name: "main", summary: "up to date" }] },
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]!.textContent).toContain("+84");
    expect(items[0]!.textContent).toContain("−12");
    expect(within(items[1]!).queryByRole("button")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review feat-import" }));
    expect(onEvent).toHaveBeenCalledWith("review", { row: expect.objectContaining({ id: "w1" }) });
  });
});

describe("preview", () => {
  it("frames its child with the address and links only to safe addresses", () => {
    show({ id: "n_pr", type: "preview" }, { page: { url: "https://money.matrix.page", status: "published" } }, [<p key="c">inside</p>]);
    expect(screen.getByRole("link", { name: "money.matrix.page" }).getAttribute("href")).toBe("https://money.matrix.page");
    expect(screen.getByText("inside")).toBeTruthy();
    expect(screen.getByText("published")).toBeTruthy();
    cleanup();
    show({ id: "n_pr", type: "preview" }, { page: { url: "javascript:alert(1)" } });
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("integration.card", () => {
  it("shows connected integrations and offers to connect the rest", () => {
    const { onEvent } = show({ id: "n_ic", type: "integration.card" }, { integration: { id: "gmail", name: "Gmail", summary: "read and draft", connected: false } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(onEvent).toHaveBeenCalledWith("connect", { id: "gmail" });
    cleanup();
    show({ id: "n_ic", type: "integration.card" }, { integration: { id: "gcal", name: "Google Calendar", connected: true } });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("connected")).toBeTruthy();
  });
});

describe("usage.meter", () => {
  it("shows the bound use against the bound limit with a meter", () => {
    show({ id: "n_um", type: "usage.meter", props: { label: "AI credit this month", format: "currency:EUR" } }, { used: 8.4, limit: 20, parts: [{ label: "building", value: 5 }, { label: "chats", value: 2.4 }, { label: "bots", value: 1 }] });
    const meter = screen.getByRole("meter", { name: "AI credit this month" }) as HTMLMeterElement;
    expect(meter.value).toBe(8.4);
    expect(meter.max).toBe(20);
    expect(screen.getByText("€8.40")).toBeTruthy();
    expect(screen.getByText("of €20.00")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["building", "chats", "bots"]);
  });
});
