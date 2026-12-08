import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createHash, randomBytes } from 'node:crypto';
import { approvalPage } from './approval-page.js';
import { MESSAGING_APPROVAL_PATH, MessagingApprovalDecisionRequestSchema, MessagingApprovalTokenSchema, type MessagingApprovalLinkView, type MessagingApprovalOutcome, type MessagingErrorCode } from '@matrix-os/contracts';
import type { ApprovalLinks, ApprovalLinkRow } from './approval-links.js';
import type { MessagingAnalytics } from './analytics.js';

export interface ApprovalRelay {
  (input: { owner: string; machineId: string; chatId: string; runId: string; approvalId: string; decision: 'approve' | 'decline'; actionDigest?: string;
    clientRequestId: string }): Promise<ApprovalRelayOutcome>;
}
/** `already_decided` carries what the canonical Chat recorded, which may differ from this visitor's choice. */
export type ApprovalRelayOutcome = { decided: 'applied' } | { decided: 'already_decided'; decision: MessagingApprovalOutcome };

function fail(c: Context, error: MessagingErrorCode, status: 401 | 403 | 404 | 409 | 413 | 422 | 503) {
  c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer');
  return c.json({ error }, status);
}

function view(row: ApprovalLinkRow, now: Date): MessagingApprovalLinkView {
  const expired = row.risk === 'high' || row.state === 'expired' || (row.state === 'pending' && new Date(row.expires_at) <= now);
  return { title: row.title, risk: row.risk, channel: row.channel, requestedAt: new Date(row.created_at).toISOString(), expiresAt: new Date(row.expires_at).toISOString(),
    state: row.state === 'decided' ? 'decided' : expired ? 'expired' : 'pending', decision: row.state === 'decided' ? row.decision : null,
    decidedSurface: row.state === 'decided' ? row.decided_surface : null };
}

/**
 * Spec 2795 C5 (R-W7, R-X3). The `/approve/:token` page (platform app shell) reads
 * `GET /api/messaging/approvals/:token` and decides with `POST .../decision`. Both need the owner's Clerk
 * session; the GET never changes state (chat apps fetch link previews); the POST needs the exact Origin.
 * The decision is relayed to the owner computer's canonical Chat approval route; the first decision wins.
 */
export function createApprovalRoutes(options: { links: ApprovalLinks; relay: ApprovalRelay; resolveOwner(c: Context): Promise<string | null>;
  publicOrigin: string; publishableKey?: string; now?: () => Date; analytics?: MessagingAnalytics }): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());

  // The page itself: rendering never reads or consumes the link (previews are safe).
  app.get(`${MESSAGING_APPROVAL_PATH}/:token`, (c) => {
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer'); c.header('X-Frame-Options', 'DENY');
    if (!options.publishableKey) return c.text('Approvals are unavailable right now.', 503);
    const nonce = randomBytes(16).toString('hex');
    c.header('Content-Security-Policy', `default-src 'self'; frame-ancestors 'none'; script-src 'self' 'nonce-${nonce}' https://clerk.matrix-os.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; connect-src 'self' https://clerk.matrix-os.com; img-src 'self' data: https://img.clerk.com https://clerk.matrix-os.com; frame-src https://challenges.cloudflare.com; worker-src 'self' blob:; object-src 'none'; base-uri 'none'`);
    return c.html(approvalPage(options.publishableKey, nonce));
  });
  async function owner(c: Context) {
    const token = MessagingApprovalTokenSchema.safeParse(c.req.param('token'));
    if (!token.success) return { error: fail(c, 'invalid', 422) } as const;
    const resolved = await options.resolveOwner(c);
    if (!resolved) return { error: fail(c, 'forbidden', 401) } as const;
    return { token: token.data, owner: resolved } as const;
  }

  app.get('/api/messaging/approvals/:token', async (c) => {
    const found = await owner(c);
    if ('error' in found) return found.error;
    const row = await options.links.view(found.token, found.owner);
    // Another person's link is indistinguishable from a missing one.
    if (!row) return fail(c, 'not_enabled', 404);
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer');
    return c.json(view(row, now()));
  });

  app.post('/api/messaging/approvals/:token/decision', bodyLimit({ maxSize: 4 * 1024, onError: (c) => fail(c, 'invalid', 413) }), async (c) => {
    if (c.req.header('origin') !== options.publicOrigin) return fail(c, 'forbidden', 403);
    const found = await owner(c);
    if ('error' in found) return found.error;
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (error instanceof Error && error.name === 'BodyLimitError') throw error;
      return fail(c, 'invalid', 422);
    }
    const input = MessagingApprovalDecisionRequestSchema.safeParse(body);
    if (!input.success) return fail(c, 'invalid', 422);
    const claimed = await options.links.claim(found.token, found.owner, input.data.decision);
    if (!claimed) {
      const row = await options.links.view(found.token, found.owner);
      if (!row) return fail(c, 'not_enabled', 404);
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'conflict', view: view(row, now()) }, 409);
    }
    const clientRequestId = `req_link_${createHash('sha256').update(`${claimed.token_hash}:${input.data.decision}`).digest('hex').slice(0, 48)}`;
    try {
      const outcome = await options.relay({ owner: found.owner, machineId: claimed.machine_id, chatId: claimed.chat_id, runId: claimed.run_id,
        approvalId: claimed.approval_id, decision: input.data.decision, clientRequestId, ...(claimed.action_digest ? { actionDigest: claimed.action_digest } : {}) });
      // R-X3: when another surface decided first, the link records that canonical decision, not this visitor's attempt.
      // The canonical activity names no surface, so it is stored as "another surface".
      const decision = outcome.decided === 'applied' ? input.data.decision : outcome.decision;
      await options.links.settle(claimed.token_hash, claimed.revision, 'decided', outcome.decided === 'applied' ? `${claimed.channel}_link` : 'another surface', decision);
      if (outcome.decided === 'applied') options.analytics?.capture(found.owner, { event: 'messaging_approval_decided', surface: `${claimed.channel}_link`, kind: 'chat' });
      c.header('Cache-Control', 'no-store');
      return c.json({ decided: outcome.decided, decision });
    } catch (error: unknown) {
      console.warn('[messaging] approval relay failed', error instanceof Error ? error.name : 'UnknownError');
      // The token is not consumed: the page offers "Try again" and the next attempt decides once.
      await options.links.settle(claimed.token_hash, claimed.revision, 'retry', '');
      return fail(c, 'unavailable', 503);
    }
  });
  return app;
}
