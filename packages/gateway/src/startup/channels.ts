/** Start bounded channel adapters and preserve their message/session lifecycle. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Dispatcher } from "../dispatcher.js";
import type { ConversationStore } from "../conversations.js";
import type { CodingAgentThreadStore, CodingAgentTurnStore } from "../coding-agents/thread-store.js";
import { registerCodingAgentAttentionNotifications } from "../coding-agents/attention-notifications.js";
import { createCodingAgentNotificationPreferenceStore } from "../coding-agents/notification-preferences.js";
import { createChannelManager, type ChannelManager } from "../channels/manager.js";
import { createOutboundQueue } from "../security/outbound-queue.js";
import { createPushAdapter, type PushAdapter } from "../channels/push.js";
import type { PushTokenStore } from "../notifications/push-tokens.js";
import type { OwnerDatabaseServices } from "./owner-database.js";
import { initializeCanonicalNotifications } from "./notifications.js";
import { isCanonicalNotificationThread } from "../notifications/canonical-thread.js";
import { createPushDeliveryReceipts } from "../notifications/delivery-receipts.js";
import { createSessionStore } from "../session-store.js";
import { createTelegramAdapter, type TelegramAdapter } from "../channels/telegram.js";
import { createTelegramStream } from "../channels/telegram-stream.js";
import { formatForChannel } from "../channels/format.js";
import type { ChannelConfig, ChannelId } from "../channels/types.js";

export interface GatewayChannelStartupOptions {
  paused?: boolean;
  notificationServices?: OwnerDatabaseServices | null;
  homePath: string;
  configPath: string;
  dispatcher: Dispatcher;
  conversations: ConversationStore;
  codingAgentThreadStore: (CodingAgentThreadStore & CodingAgentTurnStore) | undefined;
  codingAgentNotificationPreferenceStore: ReturnType<typeof createCodingAgentNotificationPreferenceStore>;
  finalizeWithSummary(sessionId: string): Promise<void>;
  logBestEffortFailure(context: string, error: unknown): void;
  /** Speech-to-text used for Telegram voice notes. Required: without it voice messages
      silently stop transcribing, which no test covers. */
  channelStt: Parameters<TelegramAdapter["setVoiceContext"]>[0]["stt"];
  /** Owner Postgres push tokens; null when the owner database is missing (push registration then fails closed). */
  pushTokens: PushTokenStore | null;
}

export interface GatewayChannels {
  closeChannels(): Promise<void>;
  channelManager: ChannelManager;
  pushAdapter: PushAdapter;
  codingAgentAttentionNotifications: ReturnType<typeof registerCodingAgentAttentionNotifications> | undefined;
  /** Settles (never rejects) once every enabled adapter has finished starting or failed to start. */
  ready: Promise<void>;
}

export function initializeGatewayChannels(options: GatewayChannelStartupOptions): GatewayChannels {
  const { homePath, configPath, dispatcher, conversations, codingAgentThreadStore,
    codingAgentNotificationPreferenceStore, finalizeWithSummary, logBestEffortFailure,
    channelStt, pushTokens } = options;
  // Channel manager -- reads config, starts enabled adapters
  let channelsConfig: Partial<Record<ChannelId, ChannelConfig>> = {};
  try {
    if (!options.paused && existsSync(configPath)) {
      const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
      channelsConfig = cfg.channels ?? {};
    }
  } catch (err: unknown) {
    logBestEffortFailure("Failed to load channel config", err);
  }

  const outboundQueue = createOutboundQueue(homePath);

  const pushAdapter = createPushAdapter({
    attentionReceipts: options.notificationServices?.kyselyInstance ? createPushDeliveryReceipts(options.notificationServices.kyselyInstance) : undefined,
    tokens: pushTokens,
    handle: process.env.MATRIX_HANDLE,
    ownerId: process.env.MATRIX_USER_ID || process.env.MATRIX_CLERK_USER_ID,
  });

  const channelSessions = createSessionStore(join(homePath, "system", "sessions.json"));

  const telegramAdapter: TelegramAdapter = createTelegramAdapter();
  telegramAdapter.setVoiceContext({ homePath, stt: channelStt });

  const channelManager: ChannelManager = createChannelManager({
    config: channelsConfig,
    adapters: {
      telegram: telegramAdapter,
      push: pushAdapter,
    },
    outboundQueue,
    onMessage: (msg) => {
      const sessionKey = `${msg.source}:${msg.senderId}`;
      const existingSessionId = channelSessions.get(sessionKey);

      // Telegram streaming: use progressive message editing
      if (msg.source === "telegram") {
        const bot = telegramAdapter.getBot();
        if (bot) {
          const stream = createTelegramStream({
            chatId: msg.chatId,
            bot,
            throttleMs: 1000,
            minInitialChars: 50,
            maxChars: 4096,
          });

          stream.startTyping();

          const text = msg.text.startsWith("/") ? msg.text.slice(1) : msg.text;
          let lastToolName: string | undefined;

          dispatcher
            .dispatch(text, existingSessionId, (event) => {
              if (event.type === "init") {
                channelSessions.set(sessionKey, event.sessionId, {
                  channel: msg.source, senderId: msg.senderId,
                  senderName: msg.senderName, chatId: msg.chatId,
                });
                conversations.begin(event.sessionId);
                conversations.addUserMessage(event.sessionId, msg.text);
              } else if (event.type === "text") {
                stream.append(event.text);
                const sid = channelSessions.get(sessionKey);
                if (sid) conversations.appendAssistantText(sid, event.text);
              } else if (event.type === "tool_start") {
                lastToolName = event.tool;
                const sid = channelSessions.get(sessionKey);
                if (sid) conversations.addToolStart(sid, event.tool);
              } else if (event.type === "tool_end") {
                const sid = channelSessions.get(sessionKey);
                if (sid) conversations.addToolEnd(sid, lastToolName ?? "unknown", event.input);
              } else if (event.type === "result") {
                const sid = channelSessions.get(sessionKey);
                if (sid) finalizeWithSummary(sid);
              }
            }, {
              channel: msg.source,
              senderId: msg.senderId,
              senderName: msg.senderName,
              chatId: msg.chatId,
            })
            .then(() => stream.flush())
            .catch((err: Error) => {
              stream.stopTyping();
              channelManager.send({
                channelId: msg.source,
                chatId: msg.chatId,
                text: `Error: ${err.message}`,
              });
            });

          return;
        }
      }

      // Default path for non-telegram channels (or telegram without bot)
      let responseText = "";
      let lastToolName: string | undefined;

      dispatcher
        .dispatch(msg.text, existingSessionId, (event) => {
          if (event.type === "init") {
            channelSessions.set(sessionKey, event.sessionId, {
              channel: msg.source, senderId: msg.senderId,
              senderName: msg.senderName, chatId: msg.chatId,
            });
            conversations.begin(event.sessionId);
            conversations.addUserMessage(event.sessionId, msg.text);
          } else if (event.type === "text") {
            responseText += event.text;
            const sid = channelSessions.get(sessionKey);
            if (sid) conversations.appendAssistantText(sid, event.text);
          } else if (event.type === "tool_start") {
            lastToolName = event.tool;
            const sid = channelSessions.get(sessionKey);
            if (sid) conversations.addToolStart(sid, event.tool);
          } else if (event.type === "tool_end") {
            const sid = channelSessions.get(sessionKey);
            if (sid) conversations.addToolEnd(sid, lastToolName ?? "unknown", event.input);
          } else if (event.type === "result") {
            const sid = channelSessions.get(sessionKey);
            if (sid) finalizeWithSummary(sid);
          }
        }, {
          channel: msg.source,
          senderId: msg.senderId,
          senderName: msg.senderName,
          chatId: msg.chatId,
        })
        .then(() => {
          if (responseText) {
            const formatted = formatForChannel(msg.source, responseText);
            channelManager.send({
              channelId: msg.source,
              chatId: msg.chatId,
              text: formatted,
            });
          }
        })
        .catch((err: Error) => {
          channelManager.send({
            channelId: msg.source,
            chatId: msg.chatId,
            text: `Error: ${err.message}`,
          });
        });
    },
  });
  const codingAgentAttentionNotifications = codingAgentThreadStore
    ? registerCodingAgentAttentionNotifications({
      threads: codingAgentThreadStore,
      send: (reply) => channelManager.send(reply),
      preferences: codingAgentNotificationPreferenceStore,
      isCanonicalThread: async (ownerId, threadId) => {
        const services = options.notificationServices;
        return !!(services?.notificationRouter && process.env.MATRIX_NOTIFICATIONS_ROUTER !== "off"
          && services.chatRepository && await isCanonicalNotificationThread(services.chatRepository.kysely, codingAgentThreadStore, ownerId, threadId));
      },
    })
    : undefined;
  if (options.notificationServices) options.notificationServices.notificationRouter = initializeCanonicalNotifications({
    db: options.notificationServices.kyselyInstance, push: pushAdapter, preferences: codingAgentNotificationPreferenceStore.preferences,
  });

  const started = channelManager.start();
  const ready = started.then(() => undefined, (err: unknown) => {
    logBestEffortFailure("Channel startup failed", err);
  });
  started.then(() => {
    if (options.paused) return;
    channelManager.replay().catch((err: unknown) => {
      logBestEffortFailure("Failed to replay queued channel messages", err);
    });

    // Register skills as Telegram slash commands
    const bot = telegramAdapter.getBot();
    if (bot?.setMyCommands) {
      try {
        const skillsDir = join(homePath, "agents", "skills");
        if (existsSync(skillsDir)) {
          const commands: Array<{ command: string; description: string }> = [];
          for (const f of readdirSync(skillsDir).filter((s) => s.endsWith(".md"))) {
            const content = readFileSync(join(skillsDir, f), "utf-8");
            const nameMatch = content.match(/^name:\s*(.+)$/m);
            const descMatch = content.match(/^description:\s*(.+)$/m);
            if (nameMatch) {
              commands.push({
                command: nameMatch[1].trim().replace(/\s+/g, "-").toLowerCase(),
                description: (descMatch?.[1]?.trim() ?? nameMatch[1].trim()).slice(0, 256),
              });
            }
          }
          if (commands.length > 0) {
            bot.setMyCommands(commands.slice(0, 100)).catch((err: unknown) => {
              logBestEffortFailure("Failed to set Telegram commands", err);
            });
          }
        }
      } catch (err: unknown) {
        logBestEffortFailure("Failed to register Telegram commands", err);
      }
    }
  });

  return { channelManager, pushAdapter, codingAgentAttentionNotifications, ready, async closeChannels() {
    codingAgentAttentionNotifications?.dispose();
    await options.notificationServices?.notificationRouter?.close();
    pushAdapter.dispose();
  } };
}
