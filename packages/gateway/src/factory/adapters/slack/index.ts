/**
 * Coordinator Slack adapter (spec 2730 Task G2). The integrator registers
 * `createSlackThreadAdapter(...)` with the thread service, mounts
 * `createSlackIntakeHandler(...)` as the deliver handler for `slack.event`,
 * and calls `adapter.close()` on shutdown. The thread service owns startup and
 * delivery retries; the adapter has no start step.
 */
export { createSlackThreadAdapter, type SlackThreadAdapter, type SlackThreadAdapterOptions, type SlackThreadOrigin } from "./adapter.js";
export { createPlatformFactorySlackClient, type FactorySlackClient, type SlackPostOutcome } from "./client.js";
export { createSlackIntakeHandler, SLACK_ACK_EMOJI, type SlackIntakeOptions, type SlackIntakeThreads } from "./intake.js";
export { FactorySlackEventPayloadSchema, slackTextToPlain, type FactorySlackEventPayload } from "./payload.js";
export { formatRunRoot, formatSlackMessage } from "./format.js";
