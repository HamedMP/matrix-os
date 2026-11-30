import { canonicalChatSafeFailureReason } from "@matrix-os/ui";
import { factoryChatFailureCopy } from "@matrix-os/ui/control-tower";
import { ZodError } from "zod/v4";
import { AppError, categoryMessage } from "../../../../shared/app-error";
import { chatSendFailureMessage } from "./chat-send-error";

export { FACTORY_CHAT_SENT_NOTICE } from "@matrix-os/ui/control-tower";

/** Card chat factory mode: the factory received the message instead of the chat's agent. Only this outcome is a success. */
export function isCanonicalChatFactorySend(error: unknown): boolean {
  return error instanceof AppError && error.factory === "sent";
}

export function canonicalChatSubmitFailureReason(error: unknown): string {
  if (error instanceof AppError) {
    const factory = factoryChatFailureCopy(error.factory);
    if (factory) return factory;
    const reason = canonicalChatSafeFailureReason(error.detail);
    return reason ?? categoryMessage(error.category);
  }
  if (error instanceof ZodError) {
    return "The message or its attachments do not match the supported format.";
  }
  return categoryMessage("server");
}

export function canonicalChatSubmitFailureMessage(error: unknown): string {
  return chatSendFailureMessage(canonicalChatSubmitFailureReason(error));
}
