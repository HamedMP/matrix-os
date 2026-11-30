import { describe, expect, it } from "vitest";
import { createFactoryEventHub, type FactoryEventSubscriber } from "../../../../packages/gateway/src/factory/coordinator/index.js";

const event = (runId = "run_aaaaaaaa1") => ({ type: "run.updated" as const, runId, revision: 2, at: "2026-11-29T10:00:00.000Z" });

function subscriber(overrides: Partial<FactoryEventSubscriber> = {}) {
  const received: unknown[] = [];
  let closed = 0;
  const value: FactoryEventSubscriber = {
    owner: false, projectIds: ["proj_a"], send: (e) => { received.push(e); }, close: () => { closed += 1; }, ...overrides,
  };
  return { value, received, closed: () => closed };
}

describe("factory event hub", () => {
  // Fault detected: a member saw run signals for a project they cannot open.
  it("sends run events only to subscribers with access to the run's project, and file events only to the owner", () => {
    const hub = createFactoryEventHub({ log: () => undefined });
    const member = subscriber();
    const outsider = subscriber({ projectIds: ["proj_b"] });
    const owner = subscriber({ owner: true, projectIds: "all" });
    for (const s of [member, outsider, owner]) hub.subscribe(s.value);
    hub.publish({ event: event(), projectId: "proj_a" });
    hub.publish({ event: { type: "files.updated", kind: "factory", id: "matrix-os", version: 2, at: "2026-11-29T10:00:00.000Z" }, projectId: null, ownerOnly: true });
    expect(member.received).toHaveLength(1);
    expect(outsider.received).toHaveLength(0);
    expect(owner.received).toHaveLength(2);
  });

  // Fault detected: one broken connection stopped delivery to everyone after it, and stayed registered.
  it("isolates a failing subscriber, keeps delivering to the rest, and evicts it", () => {
    const hub = createFactoryEventHub({ log: () => undefined });
    const broken = subscriber({ send: () => { throw new Error("socket closed"); } });
    const healthy = subscriber();
    hub.subscribe(broken.value);
    hub.subscribe(healthy.value);
    hub.publish({ event: event(), projectId: "proj_a" });
    hub.publish({ event: event(), projectId: "proj_a" });
    expect(healthy.received).toHaveLength(2);
    expect(broken.closed()).toBe(1);
    expect(hub.size()).toBe(1);
  });

  it("caps subscribers at 256, evicting stale ones first, and drains on shutdown", () => {
    let now = 0;
    const hub = createFactoryEventHub({ now: () => now, staleMs: 1000, log: () => undefined });
    const first = subscriber();
    hub.subscribe(first.value);
    now = 500;
    for (let i = 0; i < 255; i += 1) hub.subscribe(subscriber().value);
    expect(hub.size()).toBe(256);
    now = 1200;
    hub.subscribe(subscriber().value);
    expect(hub.size()).toBe(256);
    expect(first.closed()).toBe(1);
    now = 5000;
    expect(hub.sweep()).toBe(256);
    const last = subscriber();
    hub.subscribe(last.value);
    hub.shutdown();
    expect(last.closed()).toBe(1);
    expect(hub.size()).toBe(0);
    expect(hub.subscribe(subscriber().value)).toBeNull();
  });
});
