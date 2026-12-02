/** Recorded-shape Linear webhook payloads (trimmed to the fields Linear sends that the platform reads, plus noise). */
import { createHmac } from "node:crypto";

export const ORG = "8f1c2a90-1111-4c3b-9a0e-5d6f7a8b9c0d";
export const APP_USER = "a9b8c7d6-2222-4e5f-8a9b-0c1d2e3f4a5b";
export const WEBHOOK_SECRET = "lin_wh_secret_0123456789abcdef";
export const ISSUE = {
  id: "2b3c4d5e-3333-4a6b-9c8d-7e6f5a4b3c2d", identifier: "ENG-600", title: "Add a dark mode toggle",
  url: "https://linear.app/matrix-os/issue/ENG-600/add-a-dark-mode-toggle", description: "Use the settings toggle.",
  team: { id: "team-1", key: "ENG" }, priority: 2,
};
export const NIMA = { id: "c1d2e3f4-4444-4a5b-8c9d-0e1f2a3b4c5d", name: "Nima", displayName: "nima", email: "Nima@Example.com" };

export function sessionCreated(at: number, overrides: Record<string, unknown> = {}) {
  return {
    type: "AgentSessionEvent", action: "created", organizationId: ORG, oauthClientId: "client-1", appUserId: APP_USER,
    createdAt: new Date(at).toISOString(), webhookTimestamp: at, webhookId: "webhook-1",
    agentSession: {
      id: "sess-0001", status: "pending", issue: ISSUE, creator: NIMA,
      comment: { id: "cmt-0001", body: "@Matrix please take this" }, appUserId: APP_USER,
    },
    promptContext: "<issue identifier=\"ENG-600\">…</issue>",
    previousComments: [],
    ...overrides,
  };
}

export function sessionPrompted(at: number, body: string, signal?: "stop") {
  return {
    type: "AgentSessionEvent", action: "prompted", organizationId: ORG, appUserId: APP_USER, webhookTimestamp: at,
    agentSession: { id: "sess-0001", issue: ISSUE, creator: NIMA },
    agentActivity: { id: `act-${body.length}-${signal ?? "prompt"}`, signal: signal ?? null, content: { type: "prompt", body }, user: NIMA },
  };
}

export function commentCreated(at: number, input: { id: string; body: string; userId?: string; botActor?: unknown }) {
  return {
    type: "Comment", action: "create", organizationId: ORG, webhookTimestamp: at, url: `${ISSUE.url}#comment-${input.id}`,
    actor: { id: input.userId ?? NIMA.id, name: "Nima", type: "user" },
    data: {
      id: input.id, body: input.body, issueId: ISSUE.id, userId: input.userId ?? NIMA.id, issue: ISSUE,
      user: input.userId === APP_USER ? { id: APP_USER, name: "Matrix" } : NIMA, ...(input.botActor ? { botActor: input.botActor } : {}),
    },
  };
}

export function sign(body: string, secret = WEBHOOK_SECRET): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}
