import { z } from "zod/v4";
import type { CanonicalChatTransportFrame } from "#canonical-chat-content";

/** Unknown activities/context keys break released strict clients independently of message versions. */
export const ChatBotCreationWireVersionSchema = z.enum(["0", "1", "2", "3"]).default("0");
export type ChatBotCreationWireVersion = z.infer<typeof ChatBotCreationWireVersionSchema>;
/** Released clients validate chat activities and Agent records with strict schemas. */
export const BOT_SLACK_REVIEW_POLICY_ACCEPT = "application/json; matrix-slack-review-policy=1";
export function acceptsBotSlackReviewPolicy(accept: string | undefined): boolean {
  return accept?.split(",").some(value => value.trim() === BOT_SLACK_REVIEW_POLICY_ACCEPT) ?? false;
}
export function botSlackReviewPolicyAgentAccept(path: string, method: string): string | undefined {
  const endpoint = path.split("?", 1)[0];
  return (method === "GET" && endpoint === "/api/chat-agents"
    || method === "PATCH" && /^\/api\/chat-agents\/bot_[a-z0-9]+$/.test(endpoint ?? ""))
    ? BOT_SLACK_REVIEW_POLICY_ACCEPT : undefined;
}
export function chatBotCreationVersionUrl(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}botCreationVersion=3`;
}

/** Project only known envelope positions, never arbitrary user text/tool output. */
export function projectChatBotCreationResponse<T>(value: T, version: ChatBotCreationWireVersion, includeSlackReviewPolicy = false): T {
  if (version === "3" && includeSlackReviewPolicy) return value;
  function project(input: unknown, depth: number): unknown {
    if (depth > 5 || input === null || typeof input !== "object") return input;
    if (Array.isArray(input)) {
      const projected = input.map(item => project(item, depth + 1));
      return projected.every((item, index) => item === input[index]) ? input : projected;
    }
    const source = input as Record<string, unknown>;
    const result = { ...source };
    if (version !== "2" && version !== "3" && result.context && typeof result.context === "object") {
      const legacy = { ...result.context } as Record<string, unknown>;
      const snapshot = legacy.botCreation as { seed?: { kind?: unknown }; intent?: unknown } | undefined;
      if (version === "0" || snapshot?.seed?.kind === "recipe") delete legacy.botCreation;
      else if (snapshot && "intent" in snapshot) {
        const draft = { ...snapshot };
        delete draft.intent;
        legacy.botCreation = draft;
      }
      result.context = legacy;
    }
    if (Array.isArray(result.activities)) {
      const projected = result.activities.filter(activity => {
        const type = activity?.type;
        if (!includeSlackReviewPolicy && type === "bot.draft.proposed" && activity.patch
          && Object.hasOwn(activity.patch, "slackReviewPolicy")) return false;
        return version === "3" || type !== "bot.connection.requested"
          && (version === "2" || type !== "bot.setup.question" && (version === "1" || type !== "bot.draft.proposed"));
      });
      if (projected.length !== result.activities.length) result.activities = projected;
    }
    for (const key of ["content", "run", "runs", "queuedTurn", "queuedTurns"]) {
      if (key in result) result[key] = project(result[key], depth + 1);
    }
    return Object.keys(result).every(key => result[key] === source[key]) ? input : result;
  }
  return project(value, 0) as T;
}
export function projectChatBotCreationFrame(frame: CanonicalChatTransportFrame, version: ChatBotCreationWireVersion, includeSlackReviewPolicy = false): CanonicalChatTransportFrame {
  return frame.type === "chat.content" ? projectChatBotCreationResponse(frame, version, includeSlackReviewPolicy) : frame;
}
