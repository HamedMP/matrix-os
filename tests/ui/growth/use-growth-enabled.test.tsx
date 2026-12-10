// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createMatrixClient } from '@matrix-os/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useGrowthEnabled } from '../../../packages/ui/src/growth/use-growth-enabled.js';

afterEach(cleanup);

it('drops an old computer’s positive growth result while the new computer is pending', async () => {
  const first = 'https://matrix.example/vm/first';
  const second = 'https://matrix.example/vm/second';
  let denySecond!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>(async url => {
    if (url === first + '/api/v1/growth.availability.get') {
      return Response.json({ ok: true, result: { enabled: true, exportImports: false } });
    }
    expect(url).toBe(second + '/api/v1/growth.availability.get');
    return new Promise<Response>(resolve => { denySecond = resolve; });
  });

  const bind = (gatewayUrl: string) => {
    const client = createMatrixClient({ gatewayUrl, platformUrl: '', auth: { kind: 'session' }, fetch: fetcher });
    return (signal: AbortSignal) => client.growth.availability.get({}, { signal });
  };
  const { result, rerender } = renderHook(({ read }) => useGrowthEnabled(read), { initialProps: { read: bind(first) } });
  await waitFor(() => expect(result.current).toBe(true));
  const firstSignal = fetcher.mock.calls[0]?.[1]?.signal;
  expect(firstSignal?.aborted).toBe(false);
  rerender({ read: bind(second) });
  expect(result.current).toBe(false);
  expect(firstSignal?.aborted).toBe(true);
  await act(async () => {
    denySecond(Response.json({ ok: false, error: { code: 'unavailable' } }, { status: 503 }));
  });
  expect(result.current).toBe(false);
});
