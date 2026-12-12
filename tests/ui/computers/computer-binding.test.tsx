// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import {
  ComputerBindingContext, computerBindingKey, createBindingRequest, createComputerBindingStore, createComputerClientRegistry,
  useComputerBinding, useComputerClient, type ComputerBinding, type ComputerTransport,
} from "../../../packages/ui/src/computers/computer-binding.js";

// Spec 2798 §3.5/§3.6: Settings and Chat share one authenticated binding per selected computer.
afterEach(cleanup);

const target = { ownerId: "user_owner", machineId: "machine_mac", runtimeSlot: "owned-mac" };

function recordingTransport(status = 200) {
  const calls: Array<{ path: string; method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }> = [];
  const transport: ComputerTransport = async (path, init) => {
    calls.push({ path, method: init.method, headers: init.headers, body: init.body, signal: init.signal });
    return new Response(JSON.stringify({ ok: status < 400 }), { status, headers: { "content-type": "application/json" } });
  };
  return { calls, transport };
}

function bound(generation = 1, transport = recordingTransport().transport, computerId = "this-mac") {
  const controller = new AbortController();
  const binding: ComputerBinding = {
    computerId, kind: "local-node", target, generation, signal: controller.signal,
    request: createBindingRequest({ target, signal: controller.signal, transport }),
  };
  return { binding, controller };
}

describe("binding request", () => {
  // Fault: a write reaches a computer without naming the computer it was meant for.
  it("adds the binding's expected target to writes and opted-in reads, and JSON-encodes the body", async () => {
    const { calls, transport } = recordingTransport();
    const { binding } = bound(1, transport);
    await binding.request("/api/chats", { method: "POST", body: { title: "x" } });
    await binding.request("/api/chats");
    await binding.request("/api/files/list?view=folders", { expectedTarget: true });
    expect(parseChatExpectedTargetHeader(calls[0]!.headers[CHAT_EXPECTED_TARGET_HEADER])).toEqual({ status: "present", target });
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    expect(calls[0]!.body).toBe(JSON.stringify({ title: "x" }));
    expect(calls[1]!.method).toBe("GET");
    expect(calls[1]!.headers[CHAT_EXPECTED_TARGET_HEADER]).toBeUndefined();
    expect(parseChatExpectedTargetHeader(calls[2]!.headers[CHAT_EXPECTED_TARGET_HEADER])).toEqual({ status: "present", target });
  });

  // Fault: a caller could reach another origin or smuggle a path through the binding.
  it.each(["https://evil.example/api", "//evil.example/api", "api/chats", "/api/../secrets", "/api/chats\n"])("refuses %j", async (path) => {
    const { calls, transport } = recordingTransport();
    const { binding } = bound(1, transport);
    await expect(binding.request(path)).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  it("returns the Response as is, including non-2xx", async () => {
    const { binding } = bound(1, recordingTransport(409).transport);
    const response = await binding.request("/api/chats", { method: "POST", body: {} });
    expect(response.status).toBe(409);
  });

  // Fault: a late response from the previous computer, or from an unmounted view, still lands.
  it("aborts on binding invalidation and on the caller's own signal", async () => {
    const { calls, transport } = recordingTransport();
    const { binding, controller } = bound(1, transport);
    const view = new AbortController();
    await binding.request("/api/chats", { signal: view.signal });
    expect(calls[0]!.signal.aborted).toBe(false);
    view.abort();
    expect(calls[0]!.signal.aborted).toBe(true);
    await binding.request("/api/chats");
    controller.abort();
    expect(calls[1]!.signal.aborted).toBe(true);
    await expect(binding.request("/api/chats")).rejects.toMatchObject({ name: "AbortError" });
  });

  it("times out with the per-call timeout", async () => {
    vi.useFakeTimers();
    try {
      const { calls, transport } = recordingTransport();
      const { binding } = bound(1, transport);
      await binding.request("/api/chats", { timeoutMs: 50 });
      expect(calls[0]!.signal.aborted).toBe(false);
      vi.advanceTimersByTime(60);
      expect(calls[0]!.signal.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});

describe("canonical archived Chat count", () => {
  it("reads the exact aggregate from the bound owner and slot", async () => {
    const { readCanonicalChatArchiveCount } = await import("@matrix-os/ui");
    const transport = vi.fn<ComputerTransport>(async () => Response.json({ archivedCount: 4 }));
    const { binding, controller } = bound(1, transport);
    await expect(readCanonicalChatArchiveCount(binding)).resolves.toBe(4);
    const [path, request] = transport.mock.calls[0]!;
    expect(path).toBe("/api/chat-navigation/archive-count");
    expect(request.method).toBe("GET");
    expect(parseChatExpectedTargetHeader(request.headers[CHAT_EXPECTED_TARGET_HEADER])).toEqual({ status: "present", target });
    controller.abort();
  });

  it("rejects a count after binding or view invalidation and keeps malformed or unavailable counts unknown", async () => {
    const { readCanonicalChatArchiveCount } = await import("@matrix-os/ui");
    const response = Promise.withResolvers<Response>();
    const { binding, controller } = bound(1, () => response.promise);
    const pending = readCanonicalChatArchiveCount(binding);
    controller.abort();
    response.resolve(Response.json({ archivedCount: 4 }));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    const view = new AbortController();
    const late = Promise.withResolvers<Response>();
    const next = bound(2, () => late.promise);
    const pendingView = readCanonicalChatArchiveCount(next.binding, view.signal);
    view.abort();
    late.resolve(Response.json({ archivedCount: 4 }));
    await expect(pendingView).rejects.toMatchObject({ name: "AbortError" });
    next.controller.abort();

    for (const invalid of [Response.json({ archivedCount: "4" }), new Response(null, { status: 503 })]) {
      const source = bound(3, async () => invalid);
      await expect(readCanonicalChatArchiveCount(source.binding)).rejects.toThrow();
      source.controller.abort();
    }
  });
});

describe("client registry", () => {
  it("keys by computer, owner, target and generation", () => {
    expect(computerBindingKey(bound(1).binding)).not.toBe(computerBindingKey(bound(2).binding));
    expect(computerBindingKey(bound(1).binding)).not.toBe(computerBindingKey(bound(1, undefined, "main").binding));
  });

  // Fault: Chat keeps a client from the previous computer or generation.
  it("reuses a client per binding and feature, and never across generations", () => {
    const registry = createComputerClientRegistry();
    const create = vi.fn((binding: ComputerBinding) => ({ generation: binding.generation }));
    const first = bound(1).binding;
    expect(registry.client(first, "chat", create)).toBe(registry.client(first, "chat", create));
    expect(registry.client(first, "provider-settings-v3", create)).not.toBe(registry.client(first, "chat", create));
    expect(registry.client(bound(2).binding, "chat", create).generation).toBe(2);
    expect(create).toHaveBeenCalledTimes(3);
  });

  it("drops clients of an invalidated binding and caps live bindings", () => {
    const registry = createComputerClientRegistry({ maxBindings: 2 });
    const create = vi.fn(() => ({}));
    const a = bound(1);
    const before = registry.client(a.binding, "chat", create);
    a.controller.abort();
    expect(registry.client(a.binding, "chat", create)).not.toBe(before);
    for (let generation = 2; generation < 6; generation += 1) registry.client(bound(generation).binding, "chat", create);
    expect(registry.size()).toBeLessThanOrEqual(2);
  });
});

describe("hooks", () => {
  function wrapper(store: ReturnType<typeof createComputerBindingStore>) {
    return ({ children }: { children: React.ReactNode }) => <ComputerBindingContext.Provider value={store}>{children}</ComputerBindingContext.Provider>;
  }

  it("follows the host's binding state and gives a client only while bound", () => {
    const store = createComputerBindingStore({ status: "connecting", computerId: "this-mac" });
    const create = vi.fn((binding: ComputerBinding) => ({ generation: binding.generation }));
    const { result } = renderHook(() => ({ state: useComputerBinding(), client: useComputerClient("chat", create) }), { wrapper: wrapper(store) });
    expect(result.current.state.status).toBe("connecting");
    expect(result.current.client).toBeNull();
    act(() => store.set({ status: "bound", binding: bound(3).binding }));
    expect(result.current.client).toEqual({ generation: 3 });
    act(() => store.set({ status: "unbound", computerId: "this-mac", reason: "offline" }));
    expect(result.current.client).toBeNull();
  });

  it("fails closed without a host source", () => {
    const { result } = renderHook(() => useComputerBinding());
    expect(result.current).toEqual({ status: "unbound", computerId: "", reason: "signed_out" });
    render(<></>);
  });
});
