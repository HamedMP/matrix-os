import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { BrainEventSchema, type BrainEvent } from "@matrix-os/contracts/brain";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

const endPath = "Inbox/Stream end.md";

it("requests a fresh snapshot for a byte-heavy replay and still delivers the next live edit", async () => {
  const h = await createBrainHarness({ watchVault: false });
  try {
    const path = `Inbox/${Array(4).fill("é".repeat(90)).join("/")}/Note.md`;
    const change = { type: "brain.note.changed", payload: { path, change: "updated", etag: null } } as const;
    await h.db.insertInto("brain_events")
      .values(Array.from({ length: 350 }, () => ({ owner_id: OWNER, ...change }))).execute();
    const response = await h.request("/events?after=0");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    try {
      expect((await reader.read()).value).toBe("event: resync_required\ndata: {}\n\n");
      expect((await reader.read()).value).toMatch(/^event: heartbeat\n/);
      const live = await h.brain.runtime!.events.append(OWNER, change);
      expect((await reader.read()).value).toBe(`event: brain\ndata: ${JSON.stringify(live)}\n\n`);
    } finally {
      await reader.cancel();
    }
  } finally {
    await h.close();
  }
});

async function replay(h: BrainHarness, after: string): Promise<BrainEvent[]> {
  const response = await h.request(`/events?after=${after}`);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const events: BrainEvent[] = [];
  let buffer = "";
  const deadline = setTimeout(() => { void reader.cancel(); }, 3000);
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("Missing end marker in Brain event replay");
      buffer += chunk.value;
      const frames = buffer.split("\n\n");
      buffer = frames.pop()!;
      for (const frame of frames) {
        const data = frame.split("\n").find((line) => line.startsWith("data: "));
        const event = BrainEventSchema.parse(JSON.parse(data!.slice(6)));
        events.push(event);
        if (event.type === "brain.note.changed" && event.payload.path === endPath) return events;
      }
    }
  } finally {
    clearTimeout(deadline);
    await reader.cancel();
  }
}

it("replays revisioned onboarding stages and one committed capture event over the owner stream", async () => {
  const h = await createBrainHarness({ watchVault: false });
  try {
    const post = (path: string, body?: unknown) => h.request(path, { method: "POST", body: body && JSON.stringify(body) as string | undefined });
    const hello = (await (await post("/onboarding/start")).json()).session;
    const repeated = (await (await post("/onboarding/start")).json()).session;
    expect(repeated).toEqual(hello);
    const life = (await (await post("/onboarding/answers", {
      sessionId: hello.id, baseRevision: hello.revision, text: "private onboarding text",
    })).json()).session;
    const learned = (await (await post("/onboarding/stage", {
      sessionId: life.id, baseRevision: life.revision, stage: "learned",
    })).json()).session;
    const confirmed = (await (await post("/onboarding/learned/confirm", {
      sessionId: learned.id, baseRevision: learned.revision,
    })).json()).session;
    const done = (await (await post("/onboarding/complete", {
      sessionId: confirmed.id, baseRevision: confirmed.revision,
    })).json()).session;

    const input = { clientCaptureId: randomUUID(), text: "private captured text", localDate: "2026-12-08" };
    const capture = await (await post("/captures", input)).json();
    expect(await (await post("/captures", input)).json()).toMatchObject({ replayed: true, id: capture.id });
    expect((await h.request("/notes", { method: "PUT", body: JSON.stringify({ path: endPath, content: "end", baseEtag: null }) })).ok).toBe(true);

    const events = await replay(h, "0");
    const phases = events.filter((event) => event.type === "brain.onboarding.stage");
    expect(phases.map((event) => event.payload)).toEqual([hello, life, learned, confirmed, done].map((session) => ({
      sessionId: session.id, stage: session.stage, revision: session.revision,
    })));
    const captures = events.filter((event) => event.type === "brain.capture.saved");
    expect(captures.map((event) => event.payload)).toEqual([{ captureId: capture.id, channel: "overlay" }]);
    expect(events.findIndex((event) => event.type === "brain.note.changed" && event.payload.path === capture.targetPath))
      .toBeLessThan(events.indexOf(captures[0]!));
    expect((await (await h.request("/daily/2026-12-08")).json()).captured).toMatchObject([{ id: capture.id }]);
    const cursor = phases[2]!.seq;
    expect(await replay(h, cursor)).toEqual(events.filter((event) => BigInt(event.seq) > BigInt(cursor)));
  } finally {
    await h.close();
  }
});
