import { expect, it, vi } from 'vitest';
import { createClerkVerifiedEmailReader, GrowthUnavailable } from '../../../packages/platform/src/growth/clerk-email.js';

it.each([200, 503])('cancels the unread Clerk stream on overflow or refusal (%i)', async (status) => {
  const cancel = vi.fn();
  let chunks = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (++chunks <= 4) controller.enqueue(new Uint8Array(300 * 1024));
      else controller.close();
    },
    cancel,
  }, { highWaterMark: 0 });
  const emails = createClerkVerifiedEmailReader({ secretKey: 'test', fetchImpl: async () => new Response(body, { status }) });
  await expect(emails.read('user_ava')).rejects.toBeInstanceOf(GrowthUnavailable);
  expect(cancel).toHaveBeenCalledOnce();
  expect(chunks).toBe(status === 200 ? 2 : 0);
});
