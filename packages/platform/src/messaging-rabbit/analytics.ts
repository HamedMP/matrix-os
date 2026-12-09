import { PostHog } from 'posthog-node';
import { getPostHogConfig } from '@matrix-os/observability';

/**
 * Spec 2795 "PostHog events": ids and states only, never message text, phone numbers, Slack ids or
 * amounts. The distinct id is the Matrix (Clerk) user id, or a fixed platform id for system events.
 */
export type MessagingEvent =
  | { event: 'messaging_slack_route_admitted'; route: 'dm' | 'bound' }
  | { event: 'messaging_slack_route_refused'; reason: 'disabled_route' | 'unlinked' | 'at_cap' | 'connect_off' }
  | { event: 'messaging_slack_connect_sent' }
  | { event: 'messaging_slack_replayed' }
  | { event: 'messaging_slack_at_cap' }
  | { event: 'messaging_rabbit_linked'; channel: 'whatsapp' | 'telegram'; method: 'matrix_code' | 'deep_link' }
  | { event: 'messaging_rabbit_unlinked'; channel: 'whatsapp' | 'telegram' }
  | { event: 'messaging_notify_sent'; channel: 'whatsapp' | 'telegram'; kind: 'reminder' | 'done' | 'needs_you'; template: false }
  | { event: 'messaging_notify_dropped'; reason: string }
  | { event: 'messaging_approval_decided'; surface: 'whatsapp_link' | 'telegram_link' | 'slack'; kind: 'chat' };

export interface MessagingAnalytics {
  capture(distinctId: string, event: MessagingEvent): void;
  shutdown(): Promise<void>;
}

const NOOP: MessagingAnalytics = { capture: () => undefined, shutdown: async () => undefined };

export function createMessagingAnalytics(env: NodeJS.ProcessEnv): MessagingAnalytics {
  const config = getPostHogConfig(env);
  if (!config) return NOOP;
  const client = new PostHog(config.token, { ...(config.host ? { host: config.host } : {}), flushAt: 20, flushInterval: 10_000 });
  return {
    capture(distinctId, { event, ...properties }) {
      try { client.capture({ distinctId, event, properties: { ...properties, ws: 'ws13' } }); }
      catch (error: unknown) { console.warn('[messaging] analytics capture failed', error instanceof Error ? error.name : 'UnknownError'); }
    },
    async shutdown() {
      try { await client.shutdown(5_000); }
      catch (error: unknown) { console.warn('[messaging] analytics shutdown failed', error instanceof Error ? error.name : 'UnknownError'); }
    },
  };
}
