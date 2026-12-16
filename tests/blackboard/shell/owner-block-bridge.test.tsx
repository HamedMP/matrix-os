// @vitest-environment jsdom
// Spec 2797 → Owner-made blocks, C5 (T084). The block bridge is narrower than
// an app's. Faults caught: a block reaching `db`, `readData`/`writeData`,
// `service`, `integrations` or `proxyFetch` before the owner approved it; a
// gallery import drawn with powers its importer never granted; the host
// sending on a request for a power that was not granted; a grant prompt drawn
// from the gateway's words, answerable by anything but the host, or granting
// on Deny; an approval applied to a rebuilt block it was not asked for.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnerBlockCapability, OwnerBlockInfo } from "@matrix-os/contracts/blackboard";
import {
  buildOwnerBlockBridgeScript,
  capabilityForRequest,
  handleOwnerBlockMessage,
  type OwnerBlockMessageContext,
} from "../../../shell/src/blackboard/host/OwnerBlockBridge";
import { OwnerBlock } from "../../../shell/src/blackboard/host/OwnerBlock";
import { TrustPrompt } from "../../../shell/src/blackboard/host/TrustPrompt";
import { parseFrame } from "../../../shell/src/blackboard/compose/frames";
import { TrustBroker } from "../../../packages/gateway/src/blackboard/trust.js";
import { respond } from "./realtime-fakes";
import { radialClockManifest } from "../fixtures/owner-block";

const APP_POWERS = ["db", "readData", "writeData", "service", "integrations", "describeService", "proxyFetch", "gatewayFetch", "files", "ai", "collaboration", "openApp", "generate", "navigate"];

/** Runs the injected script against a stand-in window, as the block's document would. */
function runBridge(grants: OwnerBlockCapability[]) {
  const script = buildOwnerBlockBridgeScript({
    type: "owner.radial-clock", appSlug: "block-radial-clock", theme: { "--bg": "#000000" },
    frame: { props: {}, data: { meetings: [] }, width: 400 }, grants,
  });
  const posted: Array<{ message: Record<string, unknown>; ports?: MessagePort[] }> = [];
  const win: Record<string, any> = {
    parent: { postMessage: (message: Record<string, unknown>, _origin: string, ports?: MessagePort[]) => posted.push({ message, ports }) },
    addEventListener: vi.fn(),
  };
  const doc = { createElement: () => ({}), head: { appendChild: vi.fn() } };
  new Function("window", "document", "MessageChannel", script)(win, doc, MessageChannel);
  return { api: win.MatrixOS as Record<string, any>, posted };
}

function context(overrides: Partial<OwnerBlockMessageContext> = {}): OwnerBlockMessageContext {
  return {
    frame: window, type: "owner.radial-clock", appSlug: "block-radial-clock", gatewayUrl: "http://gateway",
    events: ["select"], grants: [], onEmit: vi.fn(), onFail: vi.fn(), forward: vi.fn(), ...overrides,
  };
}

function request(url: string, init: RequestInit) {
  const channel = new MessageChannel();
  const replies: unknown[] = [];
  channel.port1.onmessage = (event) => replies.push(event.data);
  const event = new MessageEvent("message", {
    data: { type: "os:bridge-fetch", block: "owner.radial-clock", payload: { url, init } }, source: window, ports: [channel.port2],
  });
  return { event, replies, port: channel.port1 };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the narrowed block bridge", () => {
  it("exposes only props, theme and emit (and its entry's plumbing) until the owner approves more", () => {
    const { api, posted } = runBridge([]);
    expect(Object.keys(api).sort()).toEqual(["emit", "fail", "onProps", "props", "theme"]);
    for (const power of APP_POWERS) expect(api[power]).toBeUndefined();
    expect(api.props).toEqual({ props: {}, data: { meetings: [] }, width: 400 });
    expect(api.theme).toEqual({ "--bg": "#000000" });
    api.emit("select", { row: { title: "Standup" } });
    expect(posted.at(-1)!.message).toEqual({ type: "bb:block-emit", block: "owner.radial-clock", event: "select", payload: { row: { title: "Standup" } } });
  });

  it("adds exactly the powers the owner approved", async () => {
    const { api, posted } = runBridge(["db"]);
    expect(typeof api.db.find).toBe("function");
    for (const power of ["readData", "writeData", "service", "integrations", "proxyFetch"]) expect(api[power]).toBeUndefined();
    const pending = api.db.find("meetings", { limit: 5 });
    expect(posted.at(-1)!.message).toMatchObject({ type: "os:bridge-fetch", payload: { url: "/api/bridge/query" } });
    expect(posted.at(-1)!.ports).toHaveLength(1);
    posted.at(-1)!.ports![0]!.postMessage({ ok: false });
    await expect(pending).rejects.toThrow("Request failed");
    expect(Object.keys(runBridge(["data", "proxyFetch"]).api)).toEqual(expect.arrayContaining(["readData", "writeData", "proxyFetch"]));
  });

  it("names the power every bridge request needs", () => {
    expect(capabilityForRequest("/api/bridge/query")).toBe("db");
    expect(capabilityForRequest("/api/bridge/data")).toBe("data");
    expect(capabilityForRequest("/api/bridge/proxy?url=https%3A%2F%2Fexample.com")).toBe("proxyFetch");
    expect(capabilityForRequest("/api/bridge/capabilities", { body: JSON.stringify({ kind: "integrations.call" }) })).toBe("service");
    expect(capabilityForRequest("/api/bridge/capabilities", { body: JSON.stringify({ kind: "integrations.list" }) })).toBe("integrations");
    expect(capabilityForRequest("/api/bridge/capabilities", { body: JSON.stringify({ kind: "capabilities" }) })).toBeNull();
    expect(capabilityForRequest("/api/bridge/ai")).toBeNull();
    expect(capabilityForRequest("/api/files")).toBeNull();
  });

  it("refuses a request for a power that was not granted, and sends a granted one on", async () => {
    const forward = vi.fn((_request: unknown, port: MessagePort) => port.close());
    const refused = request("/api/bridge/query", { method: "POST", body: "{}" });
    handleOwnerBlockMessage(refused.event, context({ forward }));
    await vi.waitFor(() => expect(refused.replies).toEqual([{ ok: false }]));
    expect(forward).not.toHaveBeenCalled();

    const sent = request("/api/bridge/query", { method: "POST", body: "{}" });
    handleOwnerBlockMessage(sent.event, context({ forward, grants: ["db"] }));
    expect(forward).toHaveBeenCalledWith({ url: "/api/bridge/query", init: { method: "POST", body: "{}" } }, expect.anything());
    const proxy = request("/api/bridge/proxy?url=x", {});
    handleOwnerBlockMessage(proxy.event, context({ forward, grants: ["db"] }));
    expect(forward).toHaveBeenCalledTimes(1);
    for (const { port } of [refused, sent, proxy]) port.close();
  });
});

describe("a gallery import and the grant prompt", () => {
  const gallery: OwnerBlockInfo = {
    type: "owner.radial-clock", appSlug: "block-radial-clock", revision: 3, origin: "gallery", grants: [],
    manifest: radialClockManifest({ capabilities: ["db", "proxyFetch"] }),
  };

  it("draws a gallery import with none of the powers it asks for, and asks the owner through the host", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (url.endsWith("/session")) return respond({ expiresAt: Date.now() + 60_000 });
      if (url.endsWith("/apps/block-radial-clock/")) return new Response("<html><head></head><body></body></html>");
      return respond({ ok: false, code: "approval_required", trustId: "tr_0123456789abcdef" }, 202);
    }));
    render(<OwnerBlock block={gallery} node={{ id: "n_clock", type: gallery.type }} data={{ meetings: [{ title: "Standup" }] }} status="ready" width={600} theme={{ preset: "night" }} gatewayUrl="http://gateway" onEvent={vi.fn()} />);
    const frame = await screen.findByTitle("Meeting clock");
    await vi.waitFor(() => expect(frame.getAttribute("srcdoc")).toBeTruthy());
    expect(frame.getAttribute("srcdoc")).not.toContain("api.db");
    expect(frame.getAttribute("srcdoc")).not.toContain("api.proxyFetch");
    const grant = calls.find(([url]) => url.endsWith("/owner-blocks/radial-clock/grants"));
    expect(grant).toBeTruthy();
    expect(JSON.parse(String(grant![1]!.body))).toEqual({ revision: 3 });
  });

  it("is drawn by the host in its own words, grants only on Allow, and only for the revision it asked about", async () => {
    const frames: string[] = [];
    const broker = new TrustBroker({ permissions: { grant: vi.fn() }, broadcast: (_owner, frame) => frames.push(JSON.stringify(frame)), log: { warn: vi.fn() } });
    const apply = vi.fn(async () => true);
    const id = broker.askGrant({ ownerId: "user_a", block: "owner.radial-clock", blockName: "Meeting clock", capabilities: ["db", "proxyFetch"], apply });
    const parsed = parseFrame(frames[0]);
    expect(parsed).toMatchObject({ type: "trust.request", request: { kind: "grant", id, block: "Meeting clock", capabilities: ["db", "proxyFetch"] } });
    if (parsed?.type !== "trust.request") throw new Error("not a trust request");

    const answers: unknown[] = [];
    render(<TrustPrompt request={parsed.request} onAnswer={(_id, answer) => answers.push(answer)} />);
    expect(screen.getByText("Read and change its app tables")).toBeTruthy();
    expect(screen.getByText("Fetch pages from the web")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Deny" }));
    fireEvent.click(screen.getByRole("button", { name: "Allow for this block" }));
    expect(answers).toEqual([{ kind: "grant", decision: "approve" }]);

    expect(await broker.answer("user_b", id, { kind: "grant", decision: "approve" })).toBeNull();
    expect(await broker.answer("user_a", id, { kind: "permission", decision: "approve" })).toBeNull();
    expect(await broker.answer("user_a", id, { kind: "grant", decision: "approve" })).toBe("approved");
    expect(apply).toHaveBeenCalledTimes(1);

    const denied = broker.askGrant({ ownerId: "user_a", block: "owner.other", blockName: "Other", capabilities: ["db"], apply });
    expect(await broker.answer("user_a", denied, { kind: "grant", decision: "deny" })).toBe("denied");
    const stale = broker.askGrant({ ownerId: "user_a", block: "owner.third", blockName: "Third", capabilities: ["db"], apply: async () => false });
    expect(await broker.answer("user_a", stale, { kind: "grant", decision: "approve" })).toBe("expired");
    expect(apply).toHaveBeenCalledTimes(1);
    broker.close();
  });
});
