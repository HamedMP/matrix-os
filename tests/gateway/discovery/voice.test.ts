import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { CONSENT_POLICY_VERSION, defaultInterviewDraft, RespondentSessionSchema, VoiceOpenSchema } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import type { DiscoveryVoiceAnswer, DiscoveryVoicePort } from "../../../packages/gateway/src/discovery/voice-bridge.js";
import { createTestDb, headerActor, programmeBody, req, staticGate } from "./helpers.js";

/** A stand-in for WS-14's interview port with the same shape. */
function fakeVoicePort() {
  const listeners = new Set<(a: DiscoveryVoiceAnswer) => void>();
  const briefs = new Set<string>();
  const said: Array<{ sessionId: string; text: string }> = [];
  let n = 0;
  const port: DiscoveryVoicePort = {
    registerBrief: (id) => { briefs.add(id); return () => briefs.delete(id); },
    say: (sessionId, text) => { said.push({ sessionId, text }); return true; },
    note: () => true,
    onInterviewAnswer: (l) => { listeners.add(l); return () => listeners.delete(l); },
    openForRespondent: ({ principalId, briefId }) => {
      if (!briefs.has(briefId)) throw new Error("Unknown interview brief");
      n += 1;
      return { sessionId: `vs_${n}_${principalId.length}`, ticket: `t${n}`, wsPath: "/ws/voice/session", epoch: 1 };
    },
  };
  const emit = (a: DiscoveryVoiceAnswer) => { for (const l of listeners) l(a); };
  return { port, briefs, said, listeners, emit };
}

const draft = { ...defaultInterviewDraft(["Finance"]), title: "Paying suppliers", goals: ["Map every step"], topics: [{ id: "receiving", title: "Receiving", required: true, questions: ["Where does an invoice arrive first?", "Who checks it?"] }] };

describe("A4 voice answers through the voice module's interview port", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let voice: ReturnType<typeof fakeVoicePort>;
  let available: boolean;
  let warnings: string[];
  let pid: string;
  let iid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    voice = fakeVoicePort();
    available = true;
    warnings = [];
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, hostKey: hostKeyFromBytes(randomBytes(32)), voicePort: () => (available ? voice.port : null), workerIntervalMs: 0, warn: (event, error) => warnings.push(`${event}: ${String(error)}`) });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await (await app.request(req("/api/discovery/programmes", { method: "POST", body: programmeBody }))).json()).programme.id;
    iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1)).id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery${path}`, { actor: "member:jonas", ...init }));
  const begin = async () => RespondentSessionSchema.parse(await (await call(`/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", body: { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION } } })).json());
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it("opens a voice turn, speaks the current question, records answers in order and speaks the next one", async () => {
    const session = await begin();
    const opened = VoiceOpenSchema.parse(await (await call(`/sessions/${session.id}/voice`, { method: "POST", body: {} })).json());
    expect(voice.briefs.has(iid)).toBe(true);
    expect(opened.question).toBe("Where does an invoice arrive first?");
    expect((await (await call(`/sessions/${session.id}/voice/ready`, { method: "POST", body: { voiceSessionId: opened.voiceSessionId } })).json()).spoken).toBe(true);
    expect(voice.said.at(-1)).toEqual({ sessionId: opened.voiceSessionId, text: "Where does an invoice arrive first?" });

    voice.emit({ sessionId: opened.voiceSessionId, ownerId: "jonas", briefId: iid, answer: "In the shared inbox", source: "voice" });
    voice.emit({ sessionId: opened.voiceSessionId, ownerId: "jonas", briefId: iid, answer: "Priya does", source: "voice" });
    const read = async () => RespondentSessionSchema.parse(await (await call(`/sessions/${session.id}`)).json());
    await vi.waitFor(async () => expect((await read()).state).toBe("ended"), { timeout: 10_000, interval: 100 });
    expect(warnings).toEqual([]);
    const after = await read();
    expect(after.segments.filter((s) => s.speaker === "respondent").map((s) => s.text)).toEqual(["In the shared inbox", "Priya does"]);
    expect(voice.said.map((s) => s.text).slice(1)).toEqual(["Who checks it?", after.segments.at(-1)!.text]);
  });

  it("ignores answers from another person or brief, and hides the session from other members", async () => {
    const session = await begin();
    const opened = VoiceOpenSchema.parse(await (await call(`/sessions/${session.id}/voice`, { method: "POST", body: {} })).json());
    voice.emit({ sessionId: opened.voiceSessionId, ownerId: "mallory", briefId: iid, answer: "spoofed", source: "voice" });
    voice.emit({ sessionId: opened.voiceSessionId, ownerId: "jonas", briefId: "div_other", answer: "spoofed", source: "voice" });
    await settle();
    expect(warnings).toEqual([]);
    const after = RespondentSessionSchema.parse(await (await call(`/sessions/${session.id}`)).json());
    expect(after.segments.some((s) => s.text === "spoofed")).toBe(false);
    expect((await call(`/sessions/${session.id}/voice`, { method: "POST", actor: "member:mallory", body: {} })).status).toBe(404);
    expect((await call(`/sessions/${session.id}/voice/ready`, { method: "POST", actor: "member:mallory", body: { voiceSessionId: opened.voiceSessionId } })).status).toBe(404);
  });

  it("answers voice_unavailable (503) when the voice module is absent, and typing still works", async () => {
    const session = await begin();
    available = false;
    const res = await call(`/sessions/${session.id}/voice`, { method: "POST", body: {} });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("voice_unavailable");
    expect((await call(`/sessions/${session.id}/answers`, { method: "POST", body: { baseRevision: session.revision, text: "typed" } })).status).toBe(200);
  });

  it("stops listening and drops its briefs on close", async () => {
    const session = await begin();
    await call(`/sessions/${session.id}/voice`, { method: "POST", body: {} });
    expect(voice.listeners.size).toBe(1);
    await runtime.close();
    expect(voice.listeners.size).toBe(0);
    expect(voice.briefs.size).toBe(0);
  });
});
