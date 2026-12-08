// @vitest-environment jsdom
import React, { useEffect } from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { registerDiscoveryVoiceSurface, type DiscoveryVoiceSurfaceProps } from "../../../packages/ui/src/discovery/respond/voice-surface.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import type { DiscoveryVoiceAnswer, DiscoveryVoicePort } from "../../../packages/gateway/src/discovery/voice-bridge.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("Answer by voice (A4) through the registered voice surface", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let iid: string;
  let unregister: (() => void) | null = null;
  const listeners = new Set<(a: DiscoveryVoiceAnswer) => void>();
  const said: string[] = [];
  let opened: string | null = null;

  const port: DiscoveryVoicePort = {
    registerBrief: () => () => undefined,
    say: (_id, text) => { said.push(text); return true; },
    note: () => true,
    onInterviewAnswer: (l) => { listeners.add(l); return () => listeners.delete(l); },
    openForRespondent: () => { opened = "vs_1"; return { sessionId: "vs_1", ticket: "t", wsPath: "/ws/voice/session", epoch: 1 }; },
  };

  function FakeSurface({ open, onConnected }: DiscoveryVoiceSurfaceProps) {
    useEffect(() => { onConnected(); }, [onConnected]);
    return <p>Listening for {open.voiceSessionId}</p>;
  }

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, voicePort: () => port, workerIntervalMs: 0 });
    const { programme } = await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 6 });
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving invoices", required: true, questions: ["Where does an invoice arrive first?", "Who checks it?"] }] };
    iid = (await runtime.interviews!.publish(programme.id, (await runtime.interviews!.create(programme.id, "owner_1", draft)).id, 1)).id;
  });
  afterEach(async () => { cleanup(); unregister?.(); unregister = null; listeners.clear(); said.length = 0; opened = null; await runtime.close(); await handle.destroy(); });

  async function startInterview() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    const client = createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
    render(<DiscoverApp client={client} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Interviews/ }));
    fireEvent.click(await screen.findByRole("button", { name: /How we pay suppliers/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Start my own interview" }));
  }

  it("hides the voice button when no surface is registered", async () => {
    await startInterview();
    expect(await screen.findByText("Voice is not available right now. You can answer in writing.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Answer in writing" }));
    expect(await screen.findByRole("heading", { name: "Where does an invoice arrive first?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Answer by voice" })).toBeNull();
  });

  it("opens the surface, speaks the question when connected, and shows a spoken answer in the transcript", async () => {
    unregister = registerDiscoveryVoiceSurface(FakeSurface);
    await startInterview();
    fireEvent.click(await screen.findByRole("button", { name: "Answer in writing" }));
    fireEvent.click(await screen.findByRole("button", { name: "Answer by voice" }));
    expect(await screen.findByText("Listening for vs_1")).toBeTruthy();
    await waitFor(() => expect(said).toEqual(["Where does an invoice arrive first?"]));
    for (const l of listeners) l({ sessionId: opened!, ownerId: "owner_1", briefId: iid, answer: "In the shared inbox", source: "voice" });
    expect(await screen.findByText("In the shared inbox", {}, { timeout: 8_000 })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Who checks it?" })).toBeTruthy();
  }, 20_000);

  it("puts a typed answer the voice module never accepted back into the text box", async () => {
    unregister = registerDiscoveryVoiceSurface(({ onClose }: DiscoveryVoiceSurfaceProps) => (
      <button type="button" onClick={() => onClose("failed", { unsentAnswer: "It arrives by email" })}>Fail with unsent answer</button>
    ));
    await startInterview();
    fireEvent.click(await screen.findByRole("button", { name: "Answer in writing" }));
    fireEvent.click(await screen.findByRole("button", { name: "Answer by voice" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fail with unsent answer" }));
    await waitFor(() => expect((screen.getByLabelText("Your answer") as HTMLTextAreaElement).value).toBe("It arrives by email"));
  });
});
