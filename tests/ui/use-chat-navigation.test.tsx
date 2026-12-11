// @vitest-environment jsdom
import React, { StrictMode, startTransition, Suspense, useState } from 'react';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CHAT_NAVIGATION_EVENT_COALESCE_MS, clearChatNavigationScopes, useChatNavigation } from '../../packages/ui/src/chat-navigation/use-chat-navigation.js';
import { clearMatrixAppSession } from '../../shell/src/lib/sign-out.js';
import type { CanonicalChatNavigationResponse } from '@matrix-os/contracts';
import type { CanonicalChatEventConnectionState } from '../../packages/ui/src/canonical-chat-event-source.js';
afterEach(() => { cleanup(); clearChatNavigationScopes(); vi.unstubAllGlobals(); });
const empty = { version: 1 as const, items: [], truncated: false };

it('clears a live Chat topic when the event stream drops and refreshes it when the stream reopens', async () => {
  const at = '2026-12-11T13:45:00.000Z';
  const live: CanonicalChatNavigationResponse = { ...empty, items: [{
    chat: { id: 'chat_live_topic', title: 'Topic', revision: 1, lifecycle: 'active', attention: 'none',
      messageCount: 0, createdAt: at, updatedAt: at },
    activeRun: { runId: 'run_topic', turnId: 'cturn_topic', status: 'running' },
    currentAction: { runId: 'run_topic', kind: 'command' },
    readState: { version: 0, unread: false, markedUnread: false, latestIncomingSeq: 0, readThroughSeq: 0 },
    classification: { kind: 'ordinary' }, persistence: 'personal',
  }] };
  const load = vi.fn(async () => live);
  let state: CanonicalChatEventConnectionState = 'open';
  let notify!: () => void;
  const eventSource = {
    subscribe: () => ({ dispose() {} }),
    connectionState: () => state,
    subscribeConnectionState(listener: () => void) { notify = listener; return { dispose() {} }; },
  };
  const hook = renderHook(() => useChatNavigation({ scope: 'live-topic', load, eventSource }));
  await waitFor(() => expect(hook.result.current.items[0]?.currentAction?.kind).toBe('command'));
  state = 'reconnecting';
  act(() => notify());
  expect(hook.result.current.items[0]).not.toHaveProperty('currentAction');
  await act(async () => hook.result.current.store!.refresh());
  expect(hook.result.current.items[0]).not.toHaveProperty('currentAction');
  state = 'open';
  act(() => notify());
  await waitFor(() => expect(hook.result.current.items[0]?.currentAction?.kind).toBe('command'));
});
it('keeps a mounted chat store live when platform sign-out fails', async () => {
  const load=vi.fn(async()=>empty);
  let emit!: (event: unknown) => void;
  const events={subscribe:vi.fn(listener=>{emit=listener;return {dispose:vi.fn()}})};
  const hook=renderHook(()=>useChatNavigation({scope:'signout-failure',load,eventSource:events}));
  await waitFor(()=>expect(hook.result.current.fresh).toBe(true));
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:503})));
  await expect(clearMatrixAppSession()).rejects.toThrow('Sign-out is temporarily unavailable');
  act(()=>emit({type:'chat.changed',chatId:'chat_one',cursor:1,revision:1,eventType:'chat.updated'}));
  await waitFor(()=>expect(load).toHaveBeenCalledTimes(2));
});
it('shares one loader and one event subscription across mounted surfaces', async () => {
  const load = vi.fn(async () => empty);
  let emit!: (event: unknown) => void;
  const dispose = vi.fn();
  const events = { subscribe: vi.fn(listener => { emit = listener; return { dispose }; }) };
  const first = renderHook(() => useChatNavigation({ scope: 'same', load, eventSource: events }));
  const second = renderHook(() => useChatNavigation({ scope: 'same', load, eventSource: events }));
  await waitFor(() => expect(first.result.current.fresh).toBe(true));
  expect(load).toHaveBeenCalledTimes(1);
  expect(events.subscribe).toHaveBeenCalledTimes(1);
  act(() => emit({ type: 'chat.changed', chatId: 'chat_one', cursor: 1, revision: 1, eventType: 'chat.updated' }));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  first.unmount();
  expect(dispose).not.toHaveBeenCalled();
  second.unmount();
  expect(dispose).toHaveBeenCalledTimes(1);
});
it('does not replace the committed authority or loader from an abandoned concurrent render', async () => {
  const original = vi.fn(async () => empty);
  const speculative = vi.fn(async () => empty);
  let change!: (next: boolean) => void;
  let refresh!: (() => Promise<void>);
  const pending = new Promise(() => { });
  function Consumer({ next }: {
    next: boolean;
  }) {
    const value = useChatNavigation({ scope: 'owner', generation: next ? 'new' : 'old', load: next ? speculative : original });
    if (next)
      throw pending;
    refresh = () => value.store!.refresh();
    return <output>{value.status}</output>;
  }
  function Host() { const [next, setNext] = useState(false); change = setNext; return <Suspense fallback='waiting'><Consumer next={next}/></Suspense>; }
  const view = render(<Host />);
  await waitFor(() => expect(view.container.textContent).toBe('ready'));
  await act(async () => startTransition(() => change(true)));
  await act(async () => refresh());
  expect(original).toHaveBeenCalledTimes(2);
  expect(speculative).not.toHaveBeenCalled();
  expect(view.container.textContent).toBe('ready');
});
it('keeps a recently revisited inactive scope when evicting at the memory cap', async () => {
  const loaders = Array.from({ length: 4 }, () => vi.fn(async () => empty));
  const mount = async (index: number) => {
    const hook = renderHook(() => useChatNavigation({ scope: `lru-${index}`, load: loaders[index]! }));
    await waitFor(() => expect(hook.result.current.fresh).toBe(true));
    hook.unmount();
  };
  await mount(0);
  await mount(1);
  await mount(2);
  await mount(0);
  await mount(3);
  await mount(0);
  expect(loaders[0]).toHaveBeenCalledTimes(1);
  await mount(1);
  expect(loaders[1]).toHaveBeenCalledTimes(2);
});
it('retains a shared event source at the source cap until its last surface unmounts', async () => {
  const load = vi.fn(async () => empty);
  const sources = Array.from({ length: 16 }, () => ({ subscribe: vi.fn(() => ({ dispose: vi.fn() })) }));
  const surfaces = sources.map(eventSource => renderHook(() => useChatNavigation({ scope: 'source-cap', load, eventSource })));
  const repeated = renderHook(() => useChatNavigation({ scope: 'source-cap', load, eventSource: sources[0] }));
  await waitFor(() => expect(repeated.result.current.fresh).toBe(true));
  const connection = sources[0]!.subscribe.mock.results[0]!.value;
  surfaces[0]!.unmount();
  expect(connection.dispose).not.toHaveBeenCalled();
  repeated.unmount();
  expect(connection.dispose).toHaveBeenCalledOnce();
});
it('revalidates when recovery replay ends while an older cold snapshot is pending', async () => {
  let release!: (value: typeof empty) => void;
  const pending = new Promise<typeof empty>(resolve => { release = resolve; });
  const load = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(empty);
  let emit!: (event: unknown) => void;
  const events = { subscribe: (listener: typeof emit) => { emit = listener; return { dispose() {} }; } };
  const hook = renderHook(() => useChatNavigation({ scope: 'recovery', load, eventSource: events }));
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  act(() => emit({ type: 'chat.full_refresh', cursor: 3 }));
  await act(async () => { release(empty); });
  await waitFor(() => expect(hook.result.current.fresh).toBe(true));
  expect(load).toHaveBeenCalledTimes(2);
});

it('shares a live replacement across simultaneous consumers when auth generation changes', async () => {
  const original = vi.fn(async () => empty);
  const replacement = vi.fn(async () => empty);
  let emit!: (event: unknown) => void;
  const events = { subscribe: vi.fn(listener => { emit = listener; return { dispose: vi.fn() }; }) };
  const values: ReturnType<typeof useChatNavigation>[] = [];
  function Consumer({ generation, index }: { generation: string; index: number }) {
    const value = useChatNavigation({ scope: 'renewed-owner', generation, load: generation === 'old' ? original : replacement, eventSource: events });
    values[index] = value;
    return <output>{value.status}</output>;
  }
  const surfaces = (generation: string) => <StrictMode><Consumer generation={generation} index={0}/><Consumer generation={generation} index={1}/></StrictMode>;
  const view = render(surfaces('old'));
  await waitFor(() => expect(view.container.textContent).toBe('readyready'));
  const previous = values[0]!.store!;
  view.rerender(surfaces('new'));
  await waitFor(() => expect(view.container.textContent).toBe('readyready'));
  expect(values[0]!.store).toBe(values[1]!.store);
  expect(values[0]!.store).not.toBe(previous);
  expect(replacement).toHaveBeenCalledOnce();
  await act(async () => { await previous.refresh(); });
  expect(original).toHaveBeenCalledOnce();
  act(() => emit({ type: 'chat.changed', chatId: 'chat_one', cursor: 1, eventType: 'chat.updated' }));
  await waitFor(() => expect(replacement).toHaveBeenCalledTimes(2));
  expect(view.container.textContent).toBe('readyready');
});

it('does not evict a mounted inactive consumer into a permanently disposed store', async () => {
  const load = vi.fn(async () => empty);
  const inactive = renderHook(({ active }: { active: boolean }) => useChatNavigation({ scope: 'mounted-inactive', load, active }), { initialProps: { active: false } });
  const other = Array.from({ length: 3 }, (_, index) => renderHook(() => useChatNavigation({ scope: `active-${index}`, load: async () => empty })));
  await waitFor(() => expect(other.every(hook => hook.result.current.fresh)).toBe(true));
  expect(load).not.toHaveBeenCalled();
  inactive.rerender({ active: true });
  await waitFor(() => expect(inactive.result.current.fresh).toBe(true));
  expect(load).toHaveBeenCalledOnce();
});

it('revalidates equal/lower reconnect cursors and lower committed live events without token refreshes', async () => {
  const load = vi.fn(async () => empty);
  let emit!: (event: unknown) => void;
  const events = { subscribe: (listener: typeof emit) => { emit = listener; return { dispose() {} }; } };
  const hook = renderHook(() => useChatNavigation({ scope: 'unordered-commits', load, eventSource: events }));
  await waitFor(() => expect(hook.result.current.fresh).toBe(true));
  vi.useFakeTimers();
  for (const [index, event] of [
    { type: 'chat.changed', chatId: 'chat_high', cursor: 10, eventType: 'chat.updated' },
    { type: 'chat.full_refresh', cursor: 10 },
    { type: 'chat.full_refresh', cursor: 8 },
    { type: 'chat.changed', chatId: 'chat_late', cursor: 9, eventType: 'chat.updated' },
  ].entries()) {
    await act(async () => { emit(event); await vi.advanceTimersByTimeAsync(CHAT_NAVIGATION_EVENT_COALESCE_MS); });
    expect(load).toHaveBeenCalledTimes(index + 2);
  }
  await act(async () => { emit({ type: 'chat.changed', chatId: 'chat_high', cursor: 11, eventType: 'run.message' }); await vi.advanceTimersByTimeAsync(CHAT_NAVIGATION_EVENT_COALESCE_MS); });
  expect(load).toHaveBeenCalledTimes(5);
  vi.useRealTimers();
});

// ENG-540: one send produced a burst of Chat events and three navigation
// reads within ~700 ms. A burst now costs one trailing read.
it('coalesces a burst of Chat events into one trailing navigation read', async () => {
  const load = vi.fn(async () => empty);
  let emit!: (event: unknown) => void;
  const dispose = vi.fn();
  const events = { subscribe: (listener: typeof emit) => { emit = listener; return { dispose }; } };
  const hook = renderHook(() => useChatNavigation({ scope: 'burst', load, eventSource: events }));
  await waitFor(() => expect(hook.result.current.fresh).toBe(true));
  vi.useFakeTimers();
  try {
    await act(async () => {
      emit({ type: 'chat.changed', chatId: 'chat_one', cursor: 1, eventType: 'turn.accepted' });
      emit({ type: 'chat.changed', chatId: 'chat_one', cursor: 2, eventType: 'chat.updated' });
      emit({ type: 'chat.changed', chatId: 'chat_one', cursor: 3, eventType: 'run.completed' });
    });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(CHAT_NAVIGATION_EVENT_COALESCE_MS); });
    expect(load).toHaveBeenCalledTimes(2);
    // A pending trailing read is cancelled with the subscription.
    await act(async () => { emit({ type: 'chat.changed', chatId: 'chat_one', cursor: 4, eventType: 'chat.updated' }); });
    hook.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(CHAT_NAVIGATION_EVENT_COALESCE_MS); });
    expect(dispose).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a pending trailing navigation read when the event source changes mid-burst', async () => {
  const load = vi.fn(async () => empty);
  let emit!: (event: unknown) => void;
  const source = () => ({ subscribe: (listener: typeof emit) => { emit = listener; return { dispose() {} }; } });
  const first = source();
  const second = source();
  const hook = renderHook(({ eventSource }) => useChatNavigation({ scope: 'source-switch', load, eventSource }), { initialProps: { eventSource: first } });
  await waitFor(() => expect(hook.result.current.fresh).toBe(true));
  vi.useFakeTimers();
  try {
    await act(async () => { emit({ type: 'chat.changed', chatId: 'chat_one', cursor: 1, eventType: 'chat.updated' }); });
    hook.rerender({ eventSource: second });
    await act(async () => { await vi.advanceTimersByTimeAsync(CHAT_NAVIGATION_EVENT_COALESCE_MS); });
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
