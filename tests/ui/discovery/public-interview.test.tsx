// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { PublicInterview } from "../../../packages/ui/src/discovery/public/PublicInterview.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { migrateDiscoveryPublic } from "../../../packages/platform/src/discovery/migration.js";
import { signRelay, type DiscoveryRelay } from "../../../packages/platform/src/discovery/relay.js";
import { createDiscoveryPublicRoutes, PUBLIC_PREFIX } from "../../../packages/platform/src/discovery/routes.js";
import { DiscoveryPublicStore } from "../../../packages/platform/src/discovery/store.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../../platform/platform-db-test-helper.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

const TOKEN = "machine-runtime-token";

describe("Public interview link end to end: /talk page → platform → signed relay → host gateway", () => {
  let gatewayDb: Awaited<ReturnType<typeof createTestDb>>;
  let platform: TestPlatformDb;
  let runtime: DiscoveryRuntime;
  let codes: string[];
  let pid: string;
  let iid: string;
  let slug: string;

  beforeEach(async () => {
    codes = [];
    gatewayDb = await createTestDb();
    runtime = await startDiscovery({ kysely: gatewayDb.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, hostKey: hostKeyFromBytes(randomBytes(32)), relaySecret: TOKEN, workerIntervalMs: 0 });
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Finance"], weeks: 4 })).programme.id;
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Map it"], audience: { teams: ["Finance"], publicLink: true }, topics: [{ id: "t1", title: "Receiving", required: true, questions: ["Where does an invoice arrive first?"] }] };
    iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1)).id;

    platform = await createTestPlatformDb();
    await migrateDiscoveryPublic(platform.db.executor);
    const store = new DiscoveryPublicStore(platform.db, "platform-secret");
    const gatewayApp = new Hono().route("/", runtime.relayRoutes);
    const relay: DiscoveryRelay = {
      async forward(link, body) {
        const raw = JSON.stringify({ ...body, jti: randomBytes(16).toString("hex"), programmeId: link.programme_id, interviewId: link.interview_id });
        const timestamp = String(Date.now());
        const response = await gatewayApp.request(new Request("http://host/api/internal/discovery/respondent", { method: "POST", headers: { "content-type": "application/json", "x-matrix-discovery-timestamp": timestamp, "x-matrix-discovery-signature": signRelay(TOKEN, timestamp, raw) }, body: raw }));
        const parsed = await response.json();
        return response.ok ? { ok: true, status: response.status, body: parsed } : { ok: false, status: response.status, code: parsed.error };
      },
    };
    const platformApp = new Hono().route(PUBLIC_PREFIX, createDiscoveryPublicRoutes({ db: platform.db, platformSecret: "platform-secret", store, relay, env: { MATRIX_FLAGS: "all" }, mailer: { sendCode: async ({ code }) => { codes.push(code); } } }));
    slug = (await store.createLink({ machineId: "m1", handle: "acme", programmeId: pid, interviewId: iid, expiresInDays: 14 }, new Date())).slug;

    // The browser: same-origin requests with a cookie jar.
    let jar = "";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "http://app.test");
      const headers = new Headers(init.headers);
      headers.set("origin", "http://app.test");
      headers.set("host", "app.test");
      if (jar) headers.set("cookie", jar);
      const response = await platformApp.request(new Request(url, { ...init, headers }));
      const cookie = response.headers.get("set-cookie");
      if (cookie) jar = cookie.split(";")[0]!;
      return response;
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    cleanup();
    await runtime.close();
    await gatewayDb.destroy();
    await destroyTestPlatformDb(platform.db);
  });

  it("verifies the email code, takes consent, answers, shares, and the organiser sees done", async () => {
    render(<PublicInterview slug={slug} />);
    fireEvent.change(await screen.findByLabelText("Your email"), { target: { value: "contractor@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    fireEvent.change(await screen.findByLabelText("6-digit code"), { target: { value: codes.at(-1) } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByRole("heading", { name: "How we pay suppliers" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Answer in writing" }));
    fireEvent.change(await screen.findByLabelText("Your answer"), { target: { value: "It arrives in the AP inbox" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Share transcript" }));
    expect(await screen.findByText("Shared. Thank you.")).toBeTruthy();

    const invitations = await runtime.interviews!.invitations(pid, iid);
    expect(invitations.items.map((i) => i.status)).toEqual(["done"]);
    const platformRows = JSON.stringify(await platform.db.executor.selectFrom("discovery_respondent_sessions" as never).selectAll().execute());
    expect(platformRows).not.toMatch(/example\.com|arrives/);
  });

  it("shows an expired link as expired", async () => {
    const { container } = render(<PublicInterview slug={"a".repeat(26)} />);
    expect(await screen.findByText("This link has expired")).toBeTruthy();
    // Phone layouts: the narrow Discover rules are container queries on this frame.
    expect(container.querySelector(".mdisc-frame > .mdisc-root.mdisc-public")).toBeTruthy();
  });
});
