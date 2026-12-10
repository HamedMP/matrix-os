// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useGrowthEnabled } from '../../../packages/ui/src/growth/use-growth-enabled.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('drops an old computer’s positive growth result while the new computer is pending', async () => {
  const first = 'https://matrix.example/vm/first';
  const second = 'https://matrix.example/vm/second';
  let denySecond!: (response: Response) => void;
  const fetcher = vi.fn(async (url: string) => {
    if (url === first + '/api/growth/enabled') return Response.json({ enabled: true });
    expect(url).toBe(second + '/api/growth/enabled');
    return new Promise<Response>(resolve => { denySecond = resolve; });
  });
  vi.stubGlobal('fetch', fetcher);

  const { result, rerender } = renderHook(({ gateway }) => useGrowthEnabled(gateway), { initialProps: { gateway: first } });
  await waitFor(() => expect(result.current).toBe(true));
  rerender({ gateway: second });
  expect(result.current).toBe(false);
  await act(async () => { denySecond(new Response(null, { status: 503 })); });
  expect(result.current).toBe(false);
});
