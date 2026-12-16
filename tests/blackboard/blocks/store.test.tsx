// @vitest-environment jsdom
// Spec 2797 → Catalog → Added from the Matrix 2.0 design file → Store and
// access. The permission review before an install is host-drawn: blocks only
// describe what an app asks for. Faults caught: a rating, install count or
// connection count that does not come from data, a permissions block that
// draws a grant button, an install that hides its failure, an icon loaded from
// an unsafe slug.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockThemeProvider, BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const { container } = render(
    <BlockThemeProvider theme={{ preset: "night" }}>
      <BlockView definition={definition} node={node} data={data} status="ready" width={720} onEvent={onEvent} />
    </BlockThemeProvider>,
  );
  return { onEvent, container };
}

const LISTING = { slug: "invoice-chaser", name: "Invoice Chaser", summary: "Polite reminders for unpaid invoices.", author: "Maya Ruiz", rating: 4.8, installs: 2140 };

describe("store.hero", () => {
  it("features one app with what it works with and asks the host to get it", () => {
    const { onEvent } = show(
      { id: "n_hero", type: "store.hero", props: { badge: "Featured" }, actions: { get: { op: "store.install" }, open: { op: "view.open" } } },
      { listing: { slug: "standup-notes", name: "Standup Notes", summary: "A two-minute standup.", author: "Matrix", integrations: [{ name: "Calendar", connected: true }, { name: "GitHub", connected: false }] } },
    );
    expect(screen.getByRole("heading", { name: "Standup Notes" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Works with" })).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Calendar · connected", "GitHub"]);
    fireEvent.click(screen.getByRole("button", { name: "Get Standup Notes" }));
    expect(onEvent).toHaveBeenCalledWith("get", { slug: "standup-notes" });
    fireEvent.click(screen.getByRole("button", { name: "See details" }));
    expect(onEvent).toHaveBeenCalledWith("open", { slug: "standup-notes" });
  });
});

describe("store.categories", () => {
  it("counts categories from data and opens one", () => {
    const { onEvent } = show({ id: "n_cat", type: "store.categories", actions: { select: { op: "view.open" } } }, { categories: [{ id: "work", name: "Work" }, { id: "money", name: "Money" }, { id: "games", name: "Games" }] });
    expect(screen.getByText("all 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Money" }));
    expect(onEvent).toHaveBeenCalledWith("select", { id: "money" });
  });
});

describe("app.card", () => {
  it("shows the author, rating and installs from data with a Get button", () => {
    const { onEvent, container } = show({ id: "n_app", type: "app.card", actions: { get: { op: "store.install" } } }, { app: { ...LISTING, slug: "../etc" } });
    const card = screen.getByRole("article", { name: "Invoice Chaser" });
    expect(card.textContent).toContain("Maya Ruiz");
    expect(within(card).getByLabelText("Rated 4.8 out of 5").textContent).toContain("4.8");
    expect(card.textContent).toContain("2.1K installs");
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("button", { name: "Get Invoice Chaser" })).toBeNull();
    cleanup();
    const second = show({ id: "n_app", type: "app.card", actions: { get: { op: "store.install" } } }, { app: LISTING });
    fireEvent.click(screen.getByRole("button", { name: "Get Invoice Chaser" }));
    expect(second.onEvent).toHaveBeenCalledWith("get", { slug: "invoice-chaser" });
  });
});

describe("app.permissions", () => {
  it("describes where an app runs and what it may touch, with no grant buttons", () => {
    show(
      { id: "n_perm", type: "app.permissions" },
      { permissions: { runsOn: [{ title: "On your Matrix computer", detail: "sandboxed" }], scopes: [{ title: "Read and send email", detail: "only threads that mention an invoice number" }, { title: "Post to one channel" }], data: [{ title: "Its own tables", detail: "clients, reminders, schedule" }] } },
    );
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Where it runs", "Permissions", "Its data"]);
    expect(within(screen.getByRole("list", { name: "Permissions" })).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("only threads that mention an invoice number")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

describe("integration.status", () => {
  it("counts connected services from data and offers Connect only for the others", () => {
    const { onEvent } = show(
      { id: "n_int", type: "integration.status", props: { note: "Installs in limited mode until connected." } },
      { integrations: [{ id: "gmail", name: "Gmail", connected: true }, { id: "stripe", name: "Stripe", connected: true }, { id: "slack", name: "Slack", summary: "tells you who still owes", connected: false }] },
    );
    expect(screen.getByText("2 of 3 connected")).toBeTruthy();
    expect(screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Connect Slack"]);
    fireEvent.click(screen.getByRole("button", { name: "Connect Slack" }));
    expect(onEvent).toHaveBeenCalledWith("connect", { id: "slack" });
    expect(screen.getByText("Installs in limited mode until connected.")).toBeTruthy();
  });
});

describe("version.history", () => {
  it("marks the current version", () => {
    show({ id: "n_ver", type: "version.history" }, { versions: [{ version: "1.4", summary: "Firmer second reminder", date: "2026-12-12" }, { version: "1.3", summary: "Stripe payment check", date: "2026-11-18" }], current: "1.4" });
    const items = within(screen.getByRole("list", { name: "Version history" })).getAllByRole("listitem");
    expect(items[0]!.getAttribute("aria-current")).toBe("true");
    expect(items[0]!.textContent).toContain("Dec 12");
    expect(items[1]!.getAttribute("aria-current")).toBeNull();
  });
});

describe("review.list", () => {
  it("shows the average and count from data and each review's stars as text for assistive tech", () => {
    show({ id: "n_rev", type: "review.list" }, { reviews: [{ id: "1", author: "Jonas B.", rating: 5, text: "Got paid on two invoices.", at: "2026-12-13T10:00:00Z" }, { id: "2", author: "Lena O.", rating: 9, text: "Waits for my OK." }], rating: 4.8, count: 312 });
    expect(screen.getByText("4.8 · 312")).toBeTruthy();
    expect(screen.getAllByLabelText(/out of 5 stars/).map((stars) => stars.getAttribute("aria-label"))).toEqual(["5 out of 5 stars", "5 out of 5 stars"]);
    expect(screen.getByText("Got paid on two invoices.")).toBeTruthy();
  });
});

describe("org.apps and role.badge", () => {
  it("lists the org's apps with the owner's role and the apps shared with them", () => {
    const { onEvent } = show(
      { id: "n_org", type: "org.apps", actions: { open: { op: "apps.open" } } },
      { apps: [{ slug: "expenses", name: "Expense approvals", role: "admin" }, { slug: "suppliers", name: "Supplier directory", role: "viewer" }], shared: [{ slug: "q1-board", name: "Q1 planning board", from: "Yohan" }] },
    );
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Org apps", "Shared with me"]);
    expect(screen.getByRole("button", { name: "Expense approvals" }).textContent).toContain("Admin");
    expect(screen.getByRole("button", { name: "Q1 planning board" }).textContent).toContain("Yohan");
    fireEvent.click(screen.getByRole("button", { name: "Supplier directory" }));
    expect(onEvent).toHaveBeenCalledWith("open", { slug: "suppliers" });
  });

  it("role.badge colours known roles from theme tokens and shows unknown roles plainly", () => {
    const { container } = show({ id: "n_role", type: "role.badge" }, { role: "admin" });
    expect(screen.getByText("Admin")).toBeTruthy();
    expect(container.innerHTML).toContain("var(--ac)");
    cleanup();
    show({ id: "n_role", type: "role.badge" }, { role: "owner of everything" });
    expect(screen.getByText("Owner of everything")).toBeTruthy();
  });
});

describe("install.status", () => {
  it("shows install progress from data", () => {
    show({ id: "n_inst", type: "install.status" }, { install: { slug: "invoice-chaser", name: "Invoice Chaser", status: "working", step: 2, steps: 3, progress: 0.64 } });
    const bar = screen.getByRole("progressbar", { name: "Installing Invoice Chaser" });
    expect(bar.getAttribute("aria-valuenow")).toBe("64");
    expect(screen.getByText("installing · 2 of 3 steps")).toBeTruthy();
  });

  it("offers Open when installed and Retry with the reason when it failed", () => {
    const done = show({ id: "n_inst", type: "install.status", actions: { open: { op: "apps.open" } } }, { install: { slug: "invoice-chaser", name: "Invoice Chaser", status: "done", computer: "Main computer" } });
    expect(screen.getByText("installed · on Main computer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Invoice Chaser" }));
    expect(done.onEvent).toHaveBeenCalledWith("open", { slug: "invoice-chaser" });
    cleanup();
    const failed = show({ id: "n_inst", type: "install.status", actions: { retry: { op: "store.install" } } }, { install: { slug: "invoice-chaser", name: "Invoice Chaser", status: "failed", error: "Stripe key expired" } });
    expect(screen.getByRole("alert").textContent).toBe("install failed · Stripe key expired");
    fireEvent.click(screen.getByRole("button", { name: "Retry Invoice Chaser" }));
    expect(failed.onEvent).toHaveBeenCalledWith("retry", { slug: "invoice-chaser" });
  });
});
