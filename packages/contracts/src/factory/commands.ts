/**
 * Slash commands (spec 2730 "Talking to employees" 2). A message is a command
 * only when, after trimming, it starts with one of the six commands followed by
 * the end of the text or whitespace. Anything else is a message for an agent.
 * Commands act only when the author is a project member; callers check that.
 */
import type { FactoryCommandName } from "./records.js";

export const FACTORY_COMMANDS = ["stop", "pause", "resume", "retry", "approve", "status"] as const satisfies readonly FactoryCommandName[];

export interface ParsedFactoryCommand {
  command: FactoryCommandName;
  /** Optional text after the command (for example an approval note), ≤ 500 characters. */
  note?: string;
}

const COMMAND_PATTERN = /^\/(stop|pause|resume|retry|approve|status)(?:\s+([\s\S]*))?$/;

export function parseFactoryCommand(text: string): ParsedFactoryCommand | null {
  if (typeof text !== "string" || text.length > 8192) return null;
  const match = COMMAND_PATTERN.exec(text.trim());
  if (!match) return null;
  const command = match[1] as FactoryCommandName;
  const note = match[2]?.trim().slice(0, 500);
  return note ? { command, note } : { command };
}
