// @vitest-environment jsdom
import React from "react";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Hono } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { Publishing } from "../../../packages/ui/src/store/Publishing.js";
import { createStoreClient, StoreRequestError, storeRequestErrorFromBody, type StorePort } from "../../../packages/ui/src/store/store-port.js";

/** A fake key in the Stripe live-key shape, assembled at runtime so no key-shaped literal is committed. */
const FAKE_STRIPE = ["sk", "live", "51HxyzABCDEFGHIJKLMNOPQRS"].join("_");
let root: string, homePath: string;

beforeAll(() => {
  // jsdom lacks pointer capture and scrollIntoView, which the shared Select uses.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => undefined;
});
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-publish-ui-"));
  homePath = join(root, "home");
  const app = join(homePath, "apps/garden");
  await mkdir(join(app, "src"), { recursive: true });
  await mkdir(join(app, "dist/assets"), { recursive: true });
  await writeFile(join(app, "matrix.json"), JSON.stringify({ name: "Garden Planner", slug: "garden", runtime: "vite" }));
  await writeFile(join(app, "index.html"), "<html>Garden</html>");
  await writeFile(join(app, "src/app.ts"), "MatrixOS.integrations.google_calendar.list_events({});\nconst owner = 'sam@gardens.example.org.uk';");
  await writeFile(join(app, "dist/assets/index.js"), `var s='${FAKE_STRIPE}';`);
});
afterEach(async () => { cleanup(); await rm(root, { recursive: true, force: true }); });

function client() {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  let versionId = "";
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "sam" },
    fetchImpl: async url => {
      // PostHog has installs and publishing on for this owner (the platform's answer).
      if (new URL(String(url)).pathname.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
      if (String(url).includes("/store/submissions")) { versionId = crypto.randomUUID(); return Response.json({ listingId: "abc:garden", versionId, version: "1.0.0", reviewRequired: true }, { status: 201 }); }
      if (String(url).includes("/store/publisher/listings")) {
        return Response.json({ items: versionId ? [{ listingId: "abc:garden", slug: "garden", name: "Garden Planner", visibility: "public", status: "draft", installCount: 0, rating: { average: 0, count: 0 }, live: null,
          latest: { versionId, version: "1.0.0", state: "in_review", reviewRequired: true, submittedAt: new Date().toISOString(), decidedAt: null,
            checks: ["manifest", "runtime", "secret_rescan", "capabilities", "remote_code", "size"].map(checkId => ({ checkId, status: "passed", detail: "ok" })), review: null } }] : [] });
      }
      return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
    },
  });
  registerStoreRoutes(app, { homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } } });
  const call = async (path: string, init?: RequestInit) => {
    const res = await app.request(path, init);
    const body = await res.json();
    if (!res.ok) throw storeRequestErrorFromBody(res.status, body);
    return body;
  };
  const json = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const port = {
    publishApps: () => call("/api/store/publish/apps"),
    draftCreate: (appSlug: string) => call("/api/store/drafts", json("POST", { type: "create", appSlug })),
    draftGet: (id: string) => call(`/api/store/drafts/${id}`),
    draftPatch: (id: string, patch: unknown) => call(`/api/store/drafts/${id}`, json("PATCH", patch)),
    draftAction: (id: string, action: string) => action === "discard" ? call(`/api/store/drafts/${id}`, json("DELETE", { type: "discard" })) : call(`/api/store/drafts/${id}/${action}`, json("POST", { type: action === "scrub" ? "start" : action })),
    publisherListings: () => call("/api/store/publisher/listings"),
  } as unknown as StorePort;
  return createStoreClient(port);
}

describe.skipIf(process.platform !== "linux")("Publishing journey (79.12 → 79.18, 79.23)", () => {
  it("Sam publishes Garden Planner: details, integrations, privacy check, review with a blocked key, visibility", async () => {
    render(<Publishing client={client()} />);
    expect(await screen.findByText("Free to publish")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    const name = await screen.findByRole("textbox", { name: /Name/ });
    expect((name as HTMLInputElement).value).toBe("Garden Planner");
    fireEvent.change(screen.getByRole("textbox", { name: /Short description/ }), { target: { value: "Plan what to plant, water and pick" } });
    expect(screen.getByText("34 of 80")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("google calendar")).toBeTruthy();
    expect(screen.getByText(/Read \d+ files?\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const review = await screen.findByRole("heading", { name: "Review what the check found" }, { timeout: 5000 });
    expect(review).toBeTruthy();
    const banner = screen.getByRole("alert");
    expect(banner.textContent).toContain("Blocks publish");
    const continueButton = screen.getByRole("button", { name: "Looks good · continue" }) as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);
    fireEvent.click(within(banner).getByRole("button", { name: "Leave the file out" }));
    await waitFor(() => expect(screen.queryByText("Blocks publish.")).toBeNull());
    const personal = screen.getByRole("region", { name: "Personal data" });
    fireEvent.click(within(personal).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(within(personal).getByRole("button", { name: "Restore" })).toBeTruthy());
    fireEvent.click(within(personal).getByRole("button", { name: "Mark reviewed" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Looks good · continue" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Looks good · continue" }));
    // Codex P0-4: org-only and link-only cannot be chosen until others can install such a listing.
    for (const name of [/Your org only/, /Anyone with the link/]) {
      const unavailable = await screen.findByRole("radio", { name }) as HTMLInputElement;
      expect(unavailable.disabled).toBe(true);
      expect(unavailable.closest("label")?.textContent).toContain("Coming soon");
    }
    expect((screen.getByRole("radio", { name: /Public/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Ready to submit" })).toBeTruthy();
    expect(screen.getByText("Visibility: Public")).toBeTruthy();
    expect(screen.getByText(/Privacy check: 1 removed · 0 kept · \d+ files checked/)).toBeTruthy();
    // Greptile #4111: earlier steps stay reachable from the stepper.
    fireEvent.click(within(screen.getByRole("list", { name: "Publish steps" })).getByRole("button", { name: /Visibility/ }));
    fireEvent.click(await screen.findByRole("radio", { name: /Public/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Ready to submit" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Submitted" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    expect(await screen.findByRole("heading", { name: "Submitted" })).toBeTruthy();
    expect(await screen.findByText("Automatic checks passed")).toBeTruthy();
    expect(screen.getByText(/6 checks passed/)).toBeTruthy();
    expect(screen.getByText(/Usually within 1 business day/)).toBeTruthy();
    expect(screen.queryByText("Live in the Matrix Store")).toBeNull();
  }, 20_000);

  it("a draft saved as link-only earlier cannot be submitted, and says what to choose instead (Codex P0-4)", async () => {
    const real = client();
    const stale = {
      ...real,
      draftCreate: async (slug: string) => {
        const draft = await real.draftCreate(slug);
        return real.draftPatch(draft.id, { type: "visibility", baseRevision: draft.revision, visibility: "link", autoUpdate: true });
      },
    };
    render(<Publishing client={stale as typeof real} />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    expect(await screen.findByRole("heading", { name: "Ready to submit" })).toBeTruthy();
    expect(screen.getByText("Sharing with your org only or by link is coming soon. Choose Public in Visibility to submit.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Submit for review" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("automatic updates cannot be switched on, and a draft that had them on saves them off (Codex r5 P2)", async () => {
    const real = client();
    const patches: unknown[] = [];
    const old = {
      ...real,
      // A draft from before: at the visibility step with automatic updates recorded as on.
      draftCreate: async (slug: string) => ({ ...(await real.draftCreate(slug)), step: "visibility" as const, autoUpdate: true }),
      draftPatch: async (id: string, patch: Parameters<typeof real.draftPatch>[1]) => { patches.push(patch); return real.draftPatch(id, patch); },
    };
    render(<Publishing client={old as typeof real} />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    const toggle = await screen.findByRole("checkbox", { name: "Send updates automatically" }) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.checked).toBe(false);
    expect(screen.getByText("Not available yet. People who install your app choose when to update it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Ready to submit" })).toBeTruthy();
    expect(patches).toEqual([expect.objectContaining({ type: "visibility", visibility: "public", autoUpdate: false })]);
  });

  it("an app named like a Matrix app cannot be picked, and says to rename it (Codex r5 P1-3)", async () => {
    // Owner-built, in a folder that carries a bundled starter's name: no computer would install it.
    const app = join(homePath, "apps/agenda");
    await mkdir(app, { recursive: true });
    await writeFile(join(app, "matrix.json"), JSON.stringify({ name: "My Agenda", runtime: "static" }));
    await writeFile(join(app, "index.html"), "<html>Agenda</html>");
    render(<Publishing client={client()} />);
    const row = (await screen.findByText("My Agenda")).closest("li")!;
    expect(within(row).getByText("Matrix already has an app with this name. Rename this app's folder to publish it.")).toBeTruthy();
    expect((within(row).getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the picker explains publishing in Figma 79.12's words, without promising visibilities it can't deliver", async () => {
    render(<Publishing client={client()} />);
    const card = await screen.findByRole("complementary", { name: "How publishing works" });
    expect([...card.querySelectorAll("li")].map(li => li.textContent)).toEqual([
      "Local privacy scrub removes secrets before publish.",
      "You review every removal before it publishes.",
      "Automated checks · first public release human-reviewed.",
    ]);
    expect(card.textContent).not.toMatch(/org-only|link-only/i);
  });

  it("a failed progress poll says so and keeps polling until the check finishes (Greptile #4111)", async () => {
    const real = client();
    let failures = 1;
    const flaky = { ...real, draftGet: (id: string, signal: AbortSignal) => failures-- > 0 ? Promise.reject(new Error("network")) : real.draftGet(id, signal) };
    render(<Publishing client={flaky as typeof real} />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("google calendar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/Trying again/, undefined, { timeout: 4000 })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Review what the check found" }, { timeout: 8000 })).toBeTruthy();
  }, 20_000);

  it("Discard draft frees the draft slot and returns to the app list (Greptile #4174)", async () => {
    render(<Publishing client={client()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    await screen.findByRole("textbox", { name: /Name/ });
    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByRole("button", { name: "Publish" })).toBeTruthy();
    expect(await readdir(join(homePath, "data/store-staging/drafts"))).toEqual([]);
  });

  it("Check again keeps the refreshed draft when the check cannot start, so the next choice does not conflict (Greptile #4174)", async () => {
    const real = client();
    let failNextScrub = false;
    const flaky = { ...real, draftAction: (id: string, action: "scrub" | "refresh" | "submit" | "new-version") => {
      if (action === "scrub" && failNextScrub) { failNextScrub = false; return Promise.reject(new StoreRequestError("busy")); }
      return real.draftAction(id, action);
    } };
    render(<Publishing client={flaky as typeof real} />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("google calendar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "Review what the check found" }, { timeout: 5000 });
    // The creator removes the key from the built file, then asks for a fresh check that cannot start.
    await writeFile(join(homePath, "apps/garden/dist/assets/index.js"), "var s=1;");
    failNextScrub = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByText("Blocks publish.")).toBeNull());
    const personal = screen.getByRole("region", { name: "Personal data" });
    fireEvent.click(within(personal).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(within(personal).getByRole("button", { name: "Restore" })).toBeTruthy());
    expect(screen.queryByText("Changed elsewhere · Review")).toBeNull();
  }, 20_000);

  it("when the check cannot start after a save, the retry uses the saved revision (Greptile #4174)", async () => {
    const real = client();
    let scrubFailures = 1;
    const flaky = { ...real, draftAction: (id: string, action: "scrub" | "refresh" | "submit" | "new-version") => action === "scrub" && scrubFailures-- > 0 ? Promise.reject(new StoreRequestError("busy")) : real.draftAction(id, action) };
    render(<Publishing client={flaky as typeof real} />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByText("google calendar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Review what the check found" }, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByText("Changed elsewhere · Review")).toBeNull();
  }, 20_000);
});
